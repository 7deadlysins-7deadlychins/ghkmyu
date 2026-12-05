# Intelligent NPC Brains

> Every NPC can have its own persistent AI brain -- it decides what to do, and
> it talks.

In VICE, pedestrians and the creatures you spawn are not limited to canned
routines. Any `Object3D` can be handed a **brain**: a persistent Cursor Agent
session that, every ~20 seconds, decides the NPC's next short-term *intent*
(wander, follow you, flee, dance, sit, ...), picks a *mood*, and occasionally
*speaks* a line that floats above its head as a neon speech bubble. Between
decisions, the game executes the current intent procedurally, every frame.

Because each brain is its **own** persistent CLI session (resumed via
`--resume <sessionId>`), an NPC's personality, memories, and back-story
accumulate organically across ticks -- the anxious tourist stays anxious, the
grumpy cabbie keeps grumbling.

This guide is the friendly companion to the contract. The authoritative
specification of the `/brain` protocol, the intent vocabulary, and the brain
system prompt is **[`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) section 7**;
when this document and the protocol disagree, the protocol wins. Everything
here was verified against `src/npc_brains.js`, `src/game.js`,
`src/agent_helpers.js`, and `server/bridge.mjs`.

- To summon and control brains by talking to the game, see
  [`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md).
- For the system-level view, see [`./ARCHITECTURE.md`](./ARCHITECTURE.md).
- For frame-budget tuning, see [`./PERFORMANCE.md`](./PERFORMANCE.md).

---

## Table of contents

1. [Concept](#1-concept)
2. [Architecture](#2-architecture)
3. [The intent vocabulary](#3-the-intent-vocabulary)
4. [Moods and speech bubbles](#4-moods-and-speech-bubbles)
5. [The `/brain` request and response](#5-the-brain-request-and-response)
6. [Owned vs borrowed eviction](#6-owned-vs-borrowed-eviction)
7. [How to make something intelligent](#7-how-to-make-something-intelligent)
8. [Tuning the brain budget](#8-tuning-the-brain-budget)
9. [Troubleshooting](#9-troubleshooting)
10. [Security](#10-security)

---

## 1) Concept

A "brain" is a periodically-LLM-driven decider attached to a single
`Object3D`. The loop has two cadences:

- **Slow (every ~22 s per NPC):** a `POST /brain` call asks the model for the
  next intent, mood, and optional spoken line.
- **Fast (every frame):** the `BrainSystem` executes the current intent
  procedurally -- moving and turning the NPC -- with zero allocations in the
  hot path.

The brain assumes `obj.position` is the NPC's **feet** position and that `obj`
is the **top-level** object for the entity (a `Group`, not a leaf mesh). It
gently keeps the NPC on its home ground level except while jumping/sitting.

The result: a handful of NPCs that feel alive and distinct -- each wandering,
reacting to you, and dropping the occasional 80s-flavoured one-liner -- without
ever pausing your game.

---

## 2) Architecture

Two pieces cooperate: the in-browser `BrainSystem` and the bridge's `/brain`
endpoint, which fronts one persistent Cursor Agent session per NPC.

```
+-----------------------------+        POST /brain          +------------------+
|  BrainSystem                |   { npc, world, sessionId } |  Bridge          |
|  src/npc_brains.js          | --------------------------> |  server/         |
|                             |                             |  bridge.mjs      |
|  per frame: _executeIntent  | <-------------------------- |  :5174           |
|  every ~22s:  _postBrain    |   { intent, sessionId }     +--------+---------+
|  DOM speech bubbles         |                                      |
+--------------+--------------+                          agent --resume <sessionId>
               |                                                     |
               | obj.position / obj.rotation.y                       v
               v                                       +---------------------------+
        the live THREE.Scene                           |  Cursor `agent` (the LLM) |
                                                       |  ONE session per NPC      |
                                                       |  model: opus-4-7          |
                                                       +---------------------------+
```

### Per-NPC persistent sessions

The first time an NPC is queried, the bridge starts a fresh Cursor Agent
session and returns its `session_id`. The `BrainSystem` stores that id on the
brain and sends it back on every subsequent tick, so the bridge runs
`agent --resume <sessionId>` and the model continues the *same* conversation.
On the first tick the brain system prompt is prepended to the body and the
request is labelled `First tick.`; on resumes only the new tick body (labelled
`Tick.`) is sent, because the agent already remembers the system prompt from
the session.

### The strict FIFO cap (and why)

To keep concurrent Cursor Agent subprocesses bounded on a developer laptop, the
registry is **hard-capped at 4 intelligent NPCs** by default
(`DEFAULT_MAX_BRAINS = 4` in `src/npc_brains.js`, and `maxBrains` is wired to
`maxIntelligent: 4` for every quality preset in `src/game.js`). The number of
concurrent in-flight `/brain` requests is capped the same way
(`maxConcurrent`), so each NPC can think independently without queuing.

`addBrain()` **always succeeds**. When the registry is already full, the
**oldest** brain is evicted first (FIFO) to make room. Insertion-order `Map`
iteration is the source of truth for "oldest". What eviction does to the body
depends on whether the brain was *owned* or *borrowed* -- see
[section 6](#6-owned-vs-borrowed-eviction).

> Note: `AGENT_PROTOCOL.md` section 7's introduction mentions a historical
> default of 5. The shipped implementation default is **4**
> (`DEFAULT_MAX_BRAINS`), which also matches the Game Master system prompt's
> "at most 4 intelligent NPCs at once" rule in section 5. This document follows
> the code.

### Scheduling and the per-frame tick

`BrainSystem.update(dt)` runs every frame from the game loop. For each brain it:

1. drops the brain if its object left the scene (defensive cleanup),
2. executes the current intent for this frame (`_executeIntent`),
3. maybe schedules a `/brain` call (`_maybeSchedule`),
4. updates the on-screen speech bubbles (`_updateBubbles`).

A `/brain` call is scheduled only when the brain is not already thinking, the
in-flight count is below `maxConcurrent`, a `bridgeUrl` is configured, and at
least `tickInterval` seconds (minus any failure backoff) have elapsed since the
last decision. Newly added brains get a randomized initial `lastDecisionAt` so
brains created in the same frame do not all fire at once. Each call uses a
per-brain `AbortController` with a **60 s** timeout (`perCallTimeout`). Failed
calls add **10 s** of backoff each, capped at **60 s**, then reset to zero on
the next success.

### Speech bubbles

Bubbles are plain DOM `<div class="npc-bubble">` nodes appended to the HUD
(`document.body`). Each frame, the active bubble's head anchor
(`obj.position.y + 2.2`) is projected to screen space; the bubble is hidden when
the NPC is behind the camera or off-screen, and removed when its time-to-live
expires (**5 s**, `bubbleTTL`). The bubble pool is capped at 20 live nodes; if
exceeded, the oldest in-use bubble is recycled. The border color is tinted by
the NPC's current mood (see [section 4](#4-moods-and-speech-bubbles)).

---

## 3) The intent vocabulary

Every tick, the model returns exactly one `intent` for the NPC. The
`BrainSystem` validates it against the set below (`VALID_INTENTS`) and falls
back to `idle` for anything unrecognized. These are executed procedurally
between ticks (constants shown are from `src/npc_brains.js`).

| Intent | What the NPC does |
| --- | --- |
| `idle` | Stand on its home spot with a gentle look-around sway. |
| `wander` | Random-walk within **25 m** of its home position, repicking a target roughly every **4 s** or on arrival. |
| `walk_to` | Walk toward `target` `{x, z}`; switch to `idle` within **1 m** (`WALK_STOP_DIST`). |
| `follow_player` | Walk toward the player; stop within **3 m** (`FOLLOW_STOP_DIST`) and keep facing them. |
| `flee_player` | Walk directly away from the player at **1.4x** speed (`FLEE_SPEED_MUL`). |
| `dance` | Spin in place (~2.2 rad/s) while bobbing up and down. |
| `observe` | Stay put and smoothly turn to face the player. |
| `chase_target` | Walk toward `target` aggressively, at **1.6x** speed (`CHASE_SPEED_MUL`). |
| `sit` | Stay still, dropped slightly with a tiny breathing motion. |
| `jump` | One vertical hop (parabolic arc, peak **1.8 m**, ~**0.8 s**), then back to `idle`. |

Movement is at the brain's own `speed` (metres/second; default **1.4**, set via
`makeIntelligent`'s `speed`). The walker turns the NPC so its local **-Z** axis
faces the direction of travel, matching the convention used by the `helpers.*`
builders so creatures spawned through `run_code` do not "moonwalk". Targets for
`walk_to` / `chase_target` are clamped to the world bounds (`+/-260`); if a
`walk_to` or `chase_target` arrives without a valid `target`, the brain falls
back to `idle`.

---

## 4) Moods and speech bubbles

Alongside the intent, the model picks a `mood`. It is validated against
`VALID_MOODS` and, when present, both stored on the brain and used to tint the
speech-bubble border. The exact mappings (`MOOD_BORDER_COLOR` in
`src/npc_brains.js`):

| Mood | Bubble border color |
| --- | --- |
| `happy` | `#54e6a4` (mint green) |
| `angry` | `#ff5a8c` (hot pink-red) |
| `curious` | `#20e9ff` (cyan) |
| `afraid` | `#b24bff` (violet) |
| `bored` | `#cccccc` (grey) |
| `excited` | `#ffd34a` (amber) |
| `mischievous` | `#ff8a3d` (orange) |

If the mood is missing or unrecognized, the bubble uses the default border
`rgba(255,62,165,0.6)` (Vice pink).

The model's optional `say` field is dialogue, not narration: it is trimmed,
clipped to **60 characters**, shown for ~5 seconds, and the system prompt asks
the model to *skip it most of the time* so a spoken line stays a high-signal,
in-character moment.

---

## 5) The `/brain` request and response

The shapes below are summarized from `AGENT_PROTOCOL.md` section 7; consult it
for the authoritative field-by-field contract.

### Request (BrainSystem -> Bridge), one NPC per call

```json
{
  "npc": {
    "id": "brain-7",
    "name": "Lupita",
    "personality": "anxious tourist who lost her map",
    "kind": "pedestrian",
    "position": { "x": -12.3, "z": 44.1 },
    "intent": "wander",
    "mood": "curious",
    "distanceToPlayer": 18.4,
    "nearby": [
      { "kind": "vehicle", "distance": 6.1 },
      { "kind": "pedestrian", "distance": 12.0 }
    ],
    "memory": ["decided to wander", "decided to observe"]
  },
  "world": {
    "timeOfDay": 19.8,
    "weather": "clear",
    "playerMode": "foot"
  },
  "sessionId": "abc-123-uuid"
}
```

Notes from the implementation:

- `position` is rounded to 0.1 m; `distanceToPlayer` likewise.
- `nearby` lists up to **3** other intelligent NPCs within **30 m**,
  nearest-first (`NEARBY_MAX`, `NEARBY_RADIUS`).
- `memory` is the brain's rolling log, capped at **6** entries
  (`MAX_MEMORY`); each tick appends a `"decided to <intent>"` line.
- `sessionId` is **omitted on the very first call** for an NPC; the bridge then
  mints a new session and returns its id.

### Response (Bridge -> BrainSystem), one intent per call

```json
{
  "intent": {
    "intent": "walk_to",
    "target": { "x": 14, "z": 22 },
    "mood": "afraid",
    "say": "Where am I? Help me find the marina."
  },
  "sessionId": "abc-123-uuid"
}
```

The `BrainSystem` persists `sessionId`, validates the intent string, copies
`target` (only meaningful for `walk_to` / `chase_target`), `mood`, and `say`,
and appends a memory entry. The bridge captures the session id from the CLI
result envelope (`session_id`) and echoes it back here.

The `/brain` endpoint **always responds 200** and fails safe: on a timeout,
spawn error, non-zero exit, malformed body, or unparseable model output it
returns `{ intent: null, sessionId }`. A `null` intent means "keep doing what
you were doing" -- the NPC retains its previous intent, so a single bad tick is
invisible to the player.

---

## 6) Owned vs borrowed eviction

When the FIFO cap forces an eviction, what happens to the evicted NPC depends
on the `owned` flag passed at `makeIntelligent` time:

- **Owned (`owned: true`)** -- an agent-spawned creature. On eviction the brain
  is torn down **and the object is removed from the scene** (poof). Always pass
  `owned: true` when you spawn a creature inside `run_code`, so eviction also
  cleans up the body instead of leaving a frozen mesh behind.
- **Borrowed (`owned: false`, the default)** -- a pre-existing game pedestrian.
  On eviction only the **brain** is removed; the pedestrian stays in the scene
  and **resumes its procedural wandering**.

In both cases, teardown also cancels any in-flight `/brain` fetch, removes the
speech bubble, and clears the brain pointers (`userData.brainId` /
`userData.brainOverride`) on the object. `removeBrain()` (and
`helpers.unmakeIntelligent`) detach a brain *without* removing the object from
the scene, regardless of the `owned` flag.

The game seeds a few **borrowed** brains at startup: it enrolls up to
`initialIntelligent` existing pedestrians with ready-made personas (Lupita the
anxious tourist, Tony the off-duty bouncer, Mae the fashionista, Jules the
dog-walker, and more), all with `owned: false`. The preset counts are 2 (low),
3 (med), and 4 (high). This is why you may see a couple of pedestrians chatting
before you have spawned anything yourself.

> Because the cap is 4 and the high preset pre-fills 4 borrowed brains, asking
> the Game Master to make a new creature intelligent will typically evict the
> oldest borrowed pedestrian to make room. The Game Master may mention this in
> its narration ("Older NPCs made room -- the city's brain budget is 4.").

---

## 7) How to make something intelligent

### Via the Game Master (just ask)

The simplest path is to talk to the game. The Game Master will spawn the
creature, tag it, add it to the scene, and call `makeIntelligent` for you. See
[`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md).

```text
spawn 3 weird alien tourists with different personalities around me
give the lion a brain -- let it act intelligently
make the aliens behave intelligently
```

### Programmatically via `helpers.makeIntelligent`

Inside a `run_code` body you call the helper directly. It forwards to
`game.brainSystem.addBrain(obj, info)` and returns the brain id (a string like
`brain-3`), or `null` if the brain system is not ready.

```js
helpers.makeIntelligent(obj, {
  name: "Zara",                          // optional; a curated 80s name is chosen if omitted
  personality: "anxious alien tourist",  // free-form, one line -- this is the back-story
  kind: "alien",                         // category label (alien | lion | robot | ...)
  speed: 1.3,                            // m/s walking speed (default 1.4)
  owned: true                            // creatures you spawned -> true (clean up body on eviction)
});
```

Rules that matter (from the source and the system prompt):

1. **Call it AFTER `helpers.addToScene(obj)`.** The brain engine expects the
   object to already be parented.
2. **Call it on the top-level group**, not a leaf mesh. The brain treats
   `obj.position` as the NPC's feet.
3. **Only make living things intelligent** -- animals, aliens, robots, ghosts,
   humans, monsters. Statues, signs, vehicles, and architecture should not get
   brains; it wastes the budget of 4 and looks odd.
4. **Pick intelligence *or* a movement animator, not both.** A brain provides
   high-level intent (walk, dance, flee); animators like `wander` provide
   low-level motion. Combining `wander` + intelligence makes them fight.
   Visual-only fidget animators (`spin`, `bob`) are fine alongside a brain.

A complete spawn-and-animate snippet (three aliens, each with its own brain):

```js
const palette = ["#54e6a4", "#b24bff", "#20e9ff"];
const persona = [
  "anxious lost tourist who keeps checking a paper map",
  "grumpy retired space-cop suspicious of everyone",
  "giddy first-timer obsessed with palm trees"
];
const names = ["Zara", "Boltzx", "Mimi"];
for (let i = 0; i < 3; i++) {
  const a = helpers.groupOf(
    helpers.cylinder(0.4, 0.55, 1.4, palette[i]),
    helpers.sphere(0.45, palette[i], 10)
  );
  a.children[1].position.y = 1.6;
  a.position.copy(helpers.groundAround((i / 3) * helpers.TAU, 8));
  helpers.tag(a, "alien");
  helpers.addToScene(a);                 // first
  helpers.makeIntelligent(a, {           // then
    name: names[i], personality: persona[i], kind: "alien", speed: 1.2, owned: true
  });
}
```

You can later detach a brain with `helpers.unmakeIntelligent(obj)` (leaves the
object in the scene).

---

## 8) Tuning the brain budget

The brain budget is configured where the `Game` constructs its `BrainSystem`,
in `src/game.js`. The relevant block (real field names):

```js
this.brainSystem = new BrainSystem({
  scene: this.scene,
  camera: this.camera,
  player: this.player.position,
  bridgeUrl: "http://localhost:5174",
  hud: document.body,
  budget: {
    tickInterval: 22,                 // seconds between decisions per NPC
    maxBrains: this._q.maxIntelligent,    // hard FIFO cap (4 across all presets)
    maxConcurrent: this._q.maxIntelligent, // max simultaneous /brain calls
    bubbleTTL: 5,                     // seconds a speech bubble stays up
    perCallTimeout: 60_000,           // ms timeout per /brain request
  },
});
```

`maxIntelligent` comes from the quality presets in the same file; it is **4**
for `low`, `med`, and `high`. The companion `initialIntelligent` (how many
existing pedestrians get borrowed brains at startup) is **2 / 3 / 4** for
`low / med / high`.

Defaults baked into `src/npc_brains.js` (used when a `budget` field is omitted):

| Constant | Default | Meaning |
| --- | --- | --- |
| `DEFAULT_TICK_INTERVAL` | `22` | seconds between decisions per NPC |
| `DEFAULT_MAX_BRAINS` | `4` | hard FIFO cap on intelligent NPCs |
| `DEFAULT_BUBBLE_TTL` | `5` | seconds a speech bubble stays up |
| `DEFAULT_PER_CALL_TIMEOUT` | `60000` | ms timeout per `/brain` request |
| `DEFAULT_SPEED` | `1.4` | m/s walk speed when `info.speed` is omitted |
| `MAX_MEMORY` | `6` | memory entries retained per brain |
| `MAX_BUBBLE_POOL` | `20` | max live speech-bubble DOM nodes |
| `NEARBY_RADIUS` / `NEARBY_MAX` | `30` / `3` | neighbor sensing radius and count |
| `FAILURE_BACKOFF_STEP` / `_MAX` | `10` / `60` | seconds of backoff added per failure, capped |

Tuning guidance:

- **Raising `maxBrains`/`maxConcurrent`** increases the number of concurrent
  Cursor Agent subprocesses. Each brain is a real CLI session; 4 is chosen for
  laptop sanity. Raise carefully.
- **Lowering `tickInterval`** makes NPCs feel more reactive but multiplies LLM
  cost and latency pressure. 22 s is a good balance.
- **`perCallTimeout` (60 s)** mirrors the bridge's `BRAIN_TIMEOUT_MS`. The brain
  prompt forbids `Task` subagents specifically so each tick stays a single fast
  response.

For the bigger performance picture, see [`./PERFORMANCE.md`](./PERFORMANCE.md).

---

## 9) Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| NPCs never speak or change behavior | The bridge is offline or the `agent` CLI is not authenticated. Start it with `npm run bridge` and confirm the console pill reads **online**. See [`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md). |
| A spawned creature froze in place when I made a new one | Expected: the FIFO cap (4) evicted the oldest brain. If the frozen mesh was agent-spawned, it should have been removed -- make sure it was created with `owned: true`. |
| Speech bubbles never appear | The model skips `say` most of the time by design, and bubbles hide when the NPC is off-screen or behind the camera. Get closer and face the NPC. |
| Brains stop deciding for a while | Repeated `/brain` failures accumulate up to 60 s of backoff per brain. Fix the bridge/CLI; backoff resets after the next success. |
| An NPC jitters or "fights" itself | A movement animator (e.g. `wander`) and a brain are both driving it. Use one or the other for motion. |
| Newly intelligent NPC ignored | `makeIntelligent` was called before `addToScene`, or on a leaf mesh instead of the group, or `game.brainSystem` was not ready (returns `null`). |
| Too much CPU from brains | Lower `maxBrains`/`maxConcurrent` or raise `tickInterval` in `src/game.js`. See [section 8](#8-tuning-the-brain-budget). |

---

## 10) Security

NPC brains are powered by the same local Cursor Agent CLI as the Game Master.
The `/brain` endpoint accepts only the constrained `{ npc, world, sessionId }`
shape and returns a constrained intent object -- it does **not** execute
arbitrary code the way `run_code` does. Still:

- The bridge binds to **localhost only**; do not expose port 5174.
- The brain system prompt forbids file writes, shell commands, and `Task`
  subagents, and the CLI runs with `--sandbox enabled`. Only run brains against
  an `agent` CLI and machine you trust.

For the full policy and how to report a vulnerability, see
[`../SECURITY.md`](../SECURITY.md).

---

## See also

- [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) -- section 7 is the
  authoritative `/brain` protocol and brain system prompt.
- [`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md) -- talking to the game; the
  `run_code` helpers including `makeIntelligent`.
- [`./ARCHITECTURE.md`](./ARCHITECTURE.md) -- the system-level view.
- [`./PERFORMANCE.md`](./PERFORMANCE.md) -- frame budget and quality presets.
- [`./EXTENDING.md`](./EXTENDING.md) -- extending the brain system.
- [`../README.md`](../README.md) -- project overview and quick start.
