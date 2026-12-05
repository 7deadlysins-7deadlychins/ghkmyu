# The AI Game Master

> Talk to the game. The world rewrites itself. No reload.

The **AI Game Master** is VICE's headline feature: an in-game console where you
type a natural-language request -- *"spawn ten women in pink and turn the
nearest building emerald"* -- and a Cursor Agent translates it into structured
actions that mutate the live Three.js world a fraction of a second later. No
build step, no page refresh, no scripting knowledge required.

This guide is the friendly companion to the contract that actually governs the
system. The single source of truth for every request shape, action type, and
system prompt is [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) -- when this
document and the protocol disagree, **the protocol wins**. Everything here was
checked against the real source (`src/agent_console.js`,
`src/agent_actions.js`, `src/agent_helpers.js`, `src/landmarks.js`, and
`server/bridge.mjs`).

- For the system-level picture, see [`./ARCHITECTURE.md`](./ARCHITECTURE.md).
- For the NPCs that get their own AI brains, see [`./NPC_BRAINS.md`](./NPC_BRAINS.md).
- For tuning and frame budget, see [`./PERFORMANCE.md`](./PERFORMANCE.md).

---

## Table of contents

1. [What it is and the "wow"](#1-what-it-is-and-the-wow)
2. [Setup](#2-setup)
3. [How it works end to end](#3-how-it-works-end-to-end)
4. [Using the console](#4-using-the-console)
5. [The action catalogue](#5-the-action-catalogue)
6. [`run_code`: the universal escape hatch](#6-run_code-the-universal-escape-hatch)
7. [`spawn_landmark`: famous buildings by name](#7-spawn_landmark-famous-buildings-by-name)
8. [Parallel prompt decomposition](#8-parallel-prompt-decomposition)
9. [Example prompt gallery](#9-example-prompt-gallery)
10. [Troubleshooting](#10-troubleshooting)
11. [Security](#11-security)

---

## 1) What it is and the "wow"

Most games ship a fixed set of cheats and a fixed set of content. VICE ships a
*translator*. You describe what you want in plain English; a large language
model (Cursor's `agent` CLI) emits a small JSON program; the game's interpreter
applies that program to the running scene.

Because the model can fall back to a `run_code` action that executes real
JavaScript against the live game, the catalogue is effectively unbounded. Ask
for a pink 18-wheeler, a stone castle, a swarm of butterflies, a glowing
purple portal, a UFO orbiting the skyline, or "make it rain hard over me" --
and it appears, in place, while you keep playing.

The standout moments:

- **Live mutation.** Buildings recolor, the sky shifts to midnight, fog rolls
  in -- all without a reload.
- **Creativity on tap.** The model builds bespoke meshes from primitives when
  no typed action fits.
- **Living results.** Spawn a lion or an alien and it can be handed its own
  persistent AI brain (see [`./NPC_BRAINS.md`](./NPC_BRAINS.md)).

---

## 2) Setup

### Prerequisites

- **Node.js >= 18** (see `engines` in `package.json`).
- **The Cursor Agent CLI**, installed and authenticated. The binary is named
  **`agent`** (not `cursor-agent`). The bridge shells out to it; if it is not
  on your `PATH` the Game Master will report itself offline. You can point the
  bridge at a differently-named binary with the `CURSOR_AGENT_BIN` environment
  variable.
- A modern browser with WebGL.

### Run two processes

The game is a static site; the Game Master needs a tiny local bridge server
next to it. Open **two terminals**:

```bash
# Terminal 1 - static file server on http://localhost:5173
npm start

# Terminal 2 - the AI bridge on http://localhost:5174
npm run bridge
```

`npm start` runs `serve` on port **5173**. `npm run bridge` runs
`node server/bridge.mjs`, which listens on port **5174** by default (override
with `--port <n>` or the `PORT` env var).

Then open `http://localhost:5173`, pick a quality preset, click **PLAY**, and
press the **backtick** key (`` ` ``) to open the console.

### What the bridge exposes

| Method + path | Purpose |
| --- | --- |
| `POST /prompt` | Translate a player prompt into `{ narration, actions }`. |
| `POST /brain` | Per-NPC brain tick (see [`./NPC_BRAINS.md`](./NPC_BRAINS.md)). |
| `GET /health` | Liveness probe; drives the console's online/offline pill. |

The bridge uses the model **`claude-opus-4-7-thinking-max-fast`** for both
endpoints. `GET /health` returns the model and endpoint list, for example:

```json
{
  "ok": true,
  "model": "claude-opus-4-7-thinking-max-fast",
  "endpoints": ["/prompt", "/brain"],
  "npc_brains": { "model": "claude-opus-4-7-thinking-max-fast", "timeout_ms": 60000 }
}
```

> The bridge binds to `localhost` only and is meant for local development. See
> [Security](#11-security) and [`../SECURITY.md`](../SECURITY.md).

---

## 3) How it works end to end

A single prompt travels through four hops and comes back as applied actions:

```
+-----------------+   POST /prompt    +------------------+   spawn agent CLI   +-----------------+
|  In-game        |  { prompt,        |  Bridge server   |  --print            |  Cursor `agent` |
|  console        | -> context }   -> |  bridge.mjs      | ------------------> |  (the LLM)      |
|  agent_console  |                   |  :5174           |  --output-format    |  model:         |
|  .js            | <- { narration,   |                  | <- json envelope    |  opus-4-7       |
+-----------------+    actions }      +------------------+                     +-----------------+
        |                                                                              |
        | onActions(actions, narration)                                                |
        v                                                                     single JSON object
+-----------------+                                                           { narration, actions }
| ActionInterpr.  |  for each action: this["_do_" + type](action)
| agent_actions   |  -> mutates game.scene / player / world / particles ...
| .js             |  -> returns one {ok, data|error} result per action
+-----------------+
```

Step by step:

1. **Console (`src/agent_console.js`).** Captures your text and a small
   advisory `context` snapshot (player position, camera yaw, on-foot vs
   driving, nearest building index, time of day, cash, wanted level), then
   `POST`s `{ prompt, context }` to `http://localhost:5174/prompt`.
2. **Bridge (`server/bridge.mjs`).** Prepends the verbatim system prompt
   (loaded from section 5 of `AGENT_PROTOCOL.md`) to your request and spawns
   the `agent` CLI in JSON-only mode.
3. **Cursor agent (the LLM).** Returns a single JSON object:
   `{ "narration": "...", "actions": [ ... ] }`. The bridge unwraps the CLI
   envelope, parses the assistant text, validates the shape, and returns it.
4. **Interpreter (`src/agent_actions.js`).** `ActionInterpreter.apply()` runs
   each action in order by dispatching to a `_do_<type>` handler, mutating the
   live `Game` instance and returning one result per action for the console to
   display.

The `context` is purely **advisory** -- the model uses it to resolve phrases
like "here" or "the nearest building", but the interpreter re-resolves
everything at apply time, so a slightly stale context is never a correctness
problem.

### The CLI invocation (for the curious)

The bridge runs the agent like this (see `AGENT_PROTOCOL.md` section 4):

```bash
agent --print --output-format json \
      --model claude-opus-4-7-thinking-max-fast \
      --force --sandbox enabled --trust \
      "<system prompt>\n\n---\n\n<player context + request>"
```

There is no `--system` flag in this CLI build, so the system prompt is
prepended to the user prompt with a `---` separator. `--force` auto-approves
tool use so the agent's parallel `Task` subagents can run unattended;
`--sandbox enabled` contains any accidental shell operations; `--trust` skips
the workspace-trust prompt. The `/prompt` timeout is **120 s** (raised from
60 s to leave room for parallel decomposition).

---

## 4) Using the console

### Opening and closing

| Key | Action |
| --- | --- |
| `` ` `` (backtick) | Toggle the console open/closed (works any time). |
| `Esc` | Close the console. |
| `Enter` | Submit the prompt. |
| `Shift+Enter` | Insert a newline instead of submitting. |
| `ArrowUp` | Recall the previous prompt (when the box is empty or you're already browsing history). |
| `ArrowDown` | Move to a newer prompt while browsing history. |

While the console is open it intercepts keystrokes in the capture phase so your
typing never leaks into gameplay controls (W/A/S/D/Space/Shift/Arrows). Opening
the console releases the pointer lock; closing it re-locks shortly after.

### Reading the transcript

Every submission appends a transcript row (the panel keeps the most recent
**8**). Each row shows:

- a timestamp and your prompt (prefixed with `>`),
- the model's **narration** (a short, playful, Vice-themed toast),
- an **actions summary** like `-> 2 actions: recolor_building, spawn_pedestrians`,
- a **per-action status list** with a green check or red cross, plus a short
  detail such as `(spawned 12/14)`, `(recolored 1)`, or `(ran, added 14)`,
- a click-to-expand view of the raw action JSON (and, for `run_code`, the first
  600 characters of the executed code).

A special yellow warning -- `no scene additions -- likely forgot addToScene` --
appears when a `run_code` action ran cleanly but did not actually add anything
to the scene. That is almost always a forgotten `helpers.addToScene(obj)` (see
[the run_code deep dive](#6-run_code-the-universal-escape-hatch)).

### The online / offline pill

The header shows a status pill: a green dot reading **online** or a dimmed dot
reading **offline**. It is driven by `GET /health` polled every **8 seconds**,
and it also updates immediately after a failed submission. If the bridge is not
running you will see:

```
Bridge offline - start it with `npm run bridge`
```

### History

Your last **20** prompts persist in `localStorage` under the key
`vice.console.history` and are available via `ArrowUp` / `ArrowDown` across
sessions.

### The request and response shapes

You never write these by hand, but they are useful when debugging. The request
the console sends:

```json
{
  "prompt": "spawn many women around me and turn the nearest building pink",
  "context": {
    "player": { "x": 0.0, "y": 0.0, "z": 0.0 },
    "cameraYaw": 0.0,
    "mode": "foot",
    "drivingKind": null,
    "nearestBuildingIndex": 7,
    "nearestBuildingDistance": 23.4,
    "buildingsCount": 64,
    "timeOfDay": 19.5,
    "cash": 0,
    "wanted": 0
  }
}
```

The response the bridge returns:

```json
{
  "narration": "Painting the closest building emerald and spawning 12 ladies in pink!",
  "actions": [
    { "type": "recolor_building", "target": "nearest", "color": "#22c55e" },
    { "type": "spawn_pedestrians", "count": 12, "options": { "shirt": "#ff85b6", "near": "player", "spread": 8 } }
  ]
}
```

`narration` is a string (<= 140 chars) shown as a toast. `actions` is executed
in order; **unknown action types are skipped with a console warning, never an
error**. The full contract lives in
[`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) sections 1 and 2.

---

## 5) The action catalogue

Every action is a JSON object with a `type` field. The interpreter
(`src/agent_actions.js`) is **defensive by contract**: counts and coordinates
are clamped to safe ranges, each handler is wrapped in `try/catch`, and
`apply()` never throws -- it returns `{ type, ok, data }` or
`{ type, ok: false, error }` per action.

The authoritative catalogue is `AGENT_PROTOCOL.md` section 3. Below it is
reorganized by theme, with a one-line example prompt for each. Coordinates are
metres in world space (the world spans roughly `[-260, 260]` on x and z).
Colors are hex (`#rrggbb`) or CSS names. `near` is either `"player"` or
`{ "x": 0, "z": 0 }`.

### Spawning

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `spawn_pedestrians` | `count` (<= 30), `options.shirt`/`shorts`/`skin`/`hair` (hex), `options.near`, `options.spread` (m) | Spawns N pedestrians on a disc around `near`. | "spawn 12 women in pink shirts around me" |
| `spawn_vehicles` | `count` (<= 8), `kind` (`convertible`/`coupe`/`motorcycle`), `color` (hex or `random`), `near` | Spawns parked vehicles. | "drop 5 random convertibles next to me" |
| `spawn_dinosaurs` | `count` (<= 8), `kind` (species or `random`), `flying` (bool), `near` | Spawns dinos via the herd internals. | "spawn 8 t-rexes near me" |
| `spawn_pickups` | `count` (<= 20), `near` | Spawns collectible pink-star pickups. | "scatter 20 pickups around here" |
| `spawn_landmark` | `kind`, `near`, `scale`, `colorAccent` | Drops a recognizable landmark (see [section 7](#7-spawn_landmark-famous-buildings-by-name)). | "spawn a Taj Mahal in front of me" |

Dinosaur `kind` accepts (from `src/dinos/*.js`):

- **Large ground:** `trex`, `brachiosaurus`, `triceratops`
- **Misc ground:** `stegosaurus`, `ankylosaurus`, `raptor`, `parasaurolophus`, `compsognathus`
- **Flying:** `pteranodon`, `quetzalcoatlus`, `microraptor` (or pass `flying: true`)
- `random` picks for you.

### World and visual mutation

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `recolor_building` | `target` (`nearest`/`all`/index), `color` | Recolors a building wall (clones the shared material first). | "make all the buildings hot pink" |
| `recolor_sky` | `horizon`, `mid`, `top`, `sun` (hex) | Updates the sky shader uniforms. | "make the sky a synthwave sunset" |
| `recolor_ocean` | `color1`, `color2` (hex) | Updates the ocean shader uniforms. | "turn the ocean neon purple" |
| `set_fog` | `color` (hex), `density` (0..0.05) | Updates `scene.fog`. | "drown the city in thick pink fog" |
| `set_time` | `hour` (0..24) | Sets the time of day. | "make it midnight" |

### Player

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `teleport_player` | `x`, `y`, `z` | Moves the player (and resets velocity). | "teleport me to the beach" |
| `teleport_to_rooftop` | `target` (`nearest`/index), `clearance` (m) | Puts the player on top of a building. | "put me on the nearest rooftop" |
| `set_player_scale` | `scale` (0.25..5) | Resizes the player. | "make me giant" |
| `set_player_speed` | `walk`, `run` (multipliers) | Stores speed multipliers (see note). | "let me run twice as fast" |
| `boost_jump` | `height` (m) | Lifts the player up by N metres right now. | "launch me 30 metres up" |
| `recolor_player_part` | `part`, `color` | Recolors one piece of the avatar (see [section 7](#the-three-escape-hatches)). | "change my t-shirt to green" |

> **Note on `set_player_speed`:** the handler stores `_walkMult` / `_runMult`
> on the player today; the `Player.update()` loop does not yet read them, so
> the multipliers are recorded but not yet applied. This is documented in the
> source as a pending wiring task -- do not rely on it taking effect yet.

### Camera

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `set_camera_distance` | `distance` (m, 0.5..60) | Changes the third-person follow distance. | "pull the camera way back" |

### Effects

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `confetti` | `near`, `color` | Confetti burst (fires 3 bursts for legibility). | "throw confetti on me" |
| `impact` | `near`, `color` | Spark burst. | "spark an explosion right here" |

### Economy and wanted

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `give_cash` | `amount` | Adds cash and refreshes the HUD. | "give me 50 grand" |
| `set_wanted` | `level` (0..5) | Sets the wanted-star level. | "max out my wanted level" |

### Utility and traffic

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `delete_near` | `kind` (`vehicle`/`pedestrian`/`dino`/`pickup`), `radius`, `near` | Removes nearby matching entities (never the player's own car). | "delete all the cars around me" |
| `disable_traffic` | -- | Freezes AI traffic. | "freeze all the traffic" |
| `enable_traffic` | -- | Resumes AI traffic. | "let the traffic move again" |
| `toast` | `message` | Shows a HUD toast (status / refusal channel). | (used by the agent itself) |
| `unknown_request` | `message` | Toast explaining the agent could not comply. | (used by the agent itself) |

### The three escape hatches

The model rarely needs to refuse, because three universal actions cover
anything the typed catalogue cannot express:

| `type` | Key args | What it does | Example prompt |
| --- | --- | --- | --- |
| `recolor_player_part` | `part` (`body`/`head`/`hair`/`shades`/`legs`/`arms`/`all`), `color` | Recolors a specific avatar piece (its material is cloned, so only you change). | "give me purple hair" |
| `spawn_landmark` | `kind`, `near`, `scale`, `colorAccent` | Drops a famous building by name. | "drop the Eiffel Tower over there" |
| `run_code` | `code` (JS string), `narration` (optional) | Executes arbitrary JavaScript with `(game, THREE, helpers)` in scope. | "build a giant pink heart in front of me" |

> Clamping happens for real: pedestrians are capped at 30, vehicles and dinos
> at 8, pickups at 20, `set_player_scale` to `[0.25, 5]`, `set_wanted` to
> `[0, 5]`, `set_fog.density` to `[0, 0.05]`, `spawn_landmark.scale` to
> `[0.2, 8]`, and all teleport coordinates to the world bounds. You can ask for
> "a thousand" of something; you will get a tasteful, safe number.

---

## 6) `run_code`: the universal escape hatch

`run_code` is what makes the Game Master feel limitless. The interpreter
compiles the model's `code` string with:

```js
new Function("game", "THREE", "helpers", `"use strict";\n(() => {\n${code}\n})();`)
```

and invokes it with three names in scope:

- **`game`** -- the live `Game` instance. It exposes `scene`, `player`,
  `vehicles`, `traffic`, `pedestrians`, `pickups`, `dinos`, `particles`, `ui`,
  `audio`, `world`, `camera`, and `timeOfDay`.
- **`THREE`** -- the Three.js module, for the rare moment raw primitives are
  needed.
- **`helpers`** -- a rich library (`src/agent_helpers.js`) of builders,
  queries, placement, color/material, effects, mutation, animation, tagging,
  and the brain bridge. This is what the model reaches for.

The handler counts `scene.children` before and after execution. If the code
ran without error but added nothing, it surfaces the
"AI code ran but added nothing" toast and the console shows a warning. Errors
are caught and shown as a toast rather than crashing the game; the result is
`{ ran: true, added, codeLength }`.

### Positioning and visibility rules (read these first)

These are the rules that keep spawns visible. They are spelled out in the
system prompt and enforced by the helpers:

- **The ground is at `y = 0`.** Anything you build must be above ground to be
  seen. The camera tilts slightly down, so a naive "in front of the camera"
  point can land underground.
- **Use ground vs sky helpers deliberately.** `helpers.groundInFront(d)`
  returns a point `d` metres ahead at `y = 0` (the right default for ground
  objects). `helpers.skyInFrontOfPlayer(d, altitude)` returns the same xz at a
  given altitude (for balloons, UFOs, hovering signs).
- **`helpers.addToScene(obj)` is mandatory.** Without it, nothing appears -- it
  is the single most common mistake.
- **Child positions are local.** Add child meshes to a `Group`, position them
  relative to the group, then place the group at a `y >= 0` anchor and add the
  *group* to the scene.
- **Stay under the budget.** Aim for **~40 meshes per call**; avoid loops with
  more than a few hundred iterations. (Animators are independently capped at
  200; the "recently added" memory keeps the last 50 spawns.)
- **No browser globals.** Do not touch `window`, `document`, `localStorage`, or
  `fetch` from inside `run_code`.

### A categorized tour of `helpers`

The helper library is grouped below by category. Names are exact; argument
order matches `src/agent_helpers.js`.

#### Queries (where is everything?)

```js
helpers.playerPos();                 // THREE.Vector3 clone of the player feet
helpers.playerParts();               // { body, head, hair, shades, legs[], arms[] }
helpers.cameraForward();             // unit look vector
helpers.inFrontOfPlayer(12);         // point 12m ahead (y=0)
helpers.groundInFront(12);           // alias: ground point ahead (y=0)
helpers.skyInFrontOfPlayer(18, 25);  // 18m ahead, 25m up
helpers.groundAround(theta, 14);     // ring point at angle theta, distance 14
helpers.nearestBuilding(pos);        // { x, z, hw, hd, h, mesh } or null
helpers.buildingsWithin(pos, 40);    // nearest-first array
helpers.nearestVehicle(pos);
helpers.nearestDino(pos, { kind, includeFlying, includeGround });
```

#### Color and material

```js
helpers.color("#ff3ea5");                  // -> THREE.Color (hex / CSS / number)
helpers.makeMat("#22c55e", { opacity: 0.6, double: true });
helpers.makeEmissive("#ff3ea5", 1.4);      // neon / glowing
helpers.makeGlass("#9ec5ff");              // translucent metallic
helpers.recolor(meshOrObstacle, "gold");   // clones material first (safe)
```

#### Geometry builders

Every builder returns a `Mesh` (or a `Group` for composites) with shadows
already disabled and a material already attached. Pass an optional final
material argument to override the auto-material.

```js
// primitives
helpers.cube(size, color);
helpers.box(w, h, d, color);
helpers.sphere(r, color, segments);
helpers.cylinder(rTop, rBot, h, color, segments);
helpers.cone(r, h, color, segments);
helpers.dome(r, color);                 // half sphere
helpers.disc(r, color, segments);
helpers.torus(r, tube, color, radialSegs, tubularSegs);
helpers.ring(rInner, rOuter, color);
helpers.plane(w, h, color);
helpers.capsule(r, length, color);

// architectural
helpers.onionDome(r, color);            // Mughal / Russian silhouette (Group)
helpers.pyramid(baseSize, h, color);    // axis-aligned square pyramid
helpers.arch(w, h, thickness, color);
helpers.pillar(r, h, color);
helpers.column(r, h, color);            // base + shaft + capital
helpers.wall(w, h, thickness, color);
helpers.slab(w, d, thickness, color);
helpers.floor(w, d, color);
helpers.minaret(r, h, color);
helpers.crescent(r, color);

// text and composites
helpers.text3D("WELCOME TO VICE", { fontSize: 96, color: "#ff3ea5", height: 4 });
helpers.tree(7, trunkColor, leafColor);
helpers.house(w, h, d, wallColor, roofColor);
helpers.groupOf(meshA, meshB, meshC);   // wrap meshes into one Group
```

#### Placement and composition

```js
helpers.place(obj, x, y, z, headingY);
helpers.placeNearPlayer(obj, dx, dy, dz);
helpers.placeFacing(obj, forward, right, up);  // relative to player facing
helpers.addToScene(obj);                       // MANDATORY for visibility
helpers.removeFromScene(obj);
helpers.scale(obj, s);
```

#### Effects

```js
helpers.confetti(at, color, bursts);
helpers.impact(at, color, count);
helpers.toast("message shown on the HUD");
helpers.cash(5000);                            // add cash, returns new total
```

#### World mutation

```js
helpers.setSky({ horizon, mid, top, sun });
helpers.setOcean({ color1, color2 });
helpers.setFog({ color, density });
helpers.freezeTraffic(true);
helpers.teleport({ x, y, z });
helpers.setPlayerScale(2.5);
helpers.setHour(21.5);
```

#### Bulk iterators

```js
helpers.eachBuilding((ob, i) => { /* ... */ });
helpers.eachVehicle((v, i) => { /* ... */ });
helpers.eachPedestrian((p, i) => { /* ... */ });
helpers.eachDino((d, i, isFlying) => { /* ... */ });
```

#### Animation and animators (make things move)

Anything you spawn is **static by default**. To make it move, register an
animator *after* `addToScene`. The game loop ticks every registered animator
each frame; animators auto-cancel when their target leaves the scene.

```js
// generic per-frame closure
helpers.animate((dt, elapsed) => { obj.rotation.y += dt; }, { ttl: Infinity, name: "spin" });

// convenience animators (shorter and safer)
helpers.spin(obj, { axis: "y", speed: 1.2 });
helpers.bob(obj, { amplitude: 0.6, period: 2.0 });
helpers.wander(obj, { speed: 1.5, radius: 30, interval: 4 });
helpers.orbit(obj, { x: 0, z: 0 }, { radius: 15, speed: 4, altitude: 8 });
helpers.follow(obj, target, { speed: 3, stopWithin: 0.5 });
helpers.chase(obj);                 // chase the player
helpers.lookAt(obj, helpers.playerPos());
helpers.float(obj, { speed: 0.8, bobAmp: 0.5 });
helpers.gravity(obj, { g: 18, bounce: 0.3 });

// control
helpers.cancel(id);
helpers.cancelAll();
helpers.activeAnimators();          // -> count
```

> Always `addToScene` *before* attaching an animator. A `spin`/`bob`/etc.
> registered before the object has a parent auto-cancels on the next frame.

#### Tagging (let later prompts find earlier spawns)

When you spawn something the player might reference later, tag it with a
singular lowercase noun before adding it. Tag each member of a group
individually so `allTagged` returns all of them.

```js
helpers.tag(lion, "lion");
helpers.addToScene(lion);

// later turn:
const lions = helpers.allTagged("lion");     // all in-scene
const one  = helpers.findByTag("lion");      // first in-scene
helpers.untag(obj, "lion");
helpers.clearTag("lion");
helpers.tags(obj);                           // -> string[]

// fallbacks when nothing is tagged:
helpers.lastSpawned();
helpers.recentlyAdded(20);                   // chronological
helpers.findByName("landmark_taj_mahal");
helpers.eachInScene((child) => { /* ... */ });
```

#### Constants and micro-utilities

```js
helpers.WORLD_HALF;   // ~260
helpers.PI; helpers.TAU;
helpers.random(min, max);
helpers.randInt(min, max);
helpers.pick(array);
helpers.clamp(v, lo, hi);
helpers.lerp(a, b, t);
helpers.degrees(rad); helpers.radians(deg);
helpers.vec3(x, y, z); helpers.vec2(x, y);
helpers.randomColor();
```

#### Make it intelligent

For living things (animals, aliens, robots, ghosts, humans, monsters), give the
spawn its own AI brain. This must run **after** `addToScene` and be called on
the top-level `Object3D` (the group), not a leaf mesh. Full details in
[`./NPC_BRAINS.md`](./NPC_BRAINS.md).

```js
helpers.makeIntelligent(obj, {
  name: "Zara",
  personality: "anxious alien tourist who keeps checking a paper map",
  kind: "alien",
  speed: 1.3,
  owned: true              // so FIFO eviction also removes the body
});
helpers.unmakeIntelligent(obj);
```

### A complete `run_code` example

The action the model would emit for "build a giant pink heart in front of me":

```json
{
  "type": "run_code",
  "code": "const p = helpers.inFrontOfPlayer(15);\nconst mat = helpers.makeEmissive('#ff3ea5', 1.0);\nconst left = helpers.sphere(4, '#ff3ea5', 16, mat);\nconst right = helpers.sphere(4, '#ff3ea5', 16, mat);\nconst bottom = helpers.cone(5, 7, '#ff3ea5', 8, mat);\nleft.position.set(p.x - 3, p.y + 8, p.z);\nright.position.set(p.x + 3, p.y + 8, p.z);\nbottom.position.set(p.x, p.y + 3, p.z);\nbottom.rotation.x = Math.PI;\nhelpers.addToScene(left);\nhelpers.addToScene(right);\nhelpers.addToScene(bottom);"
}
```

Read the same code formatted:

```js
const p = helpers.inFrontOfPlayer(15);
const mat = helpers.makeEmissive("#ff3ea5", 1.0);
const left = helpers.sphere(4, "#ff3ea5", 16, mat);
const right = helpers.sphere(4, "#ff3ea5", 16, mat);
const bottom = helpers.cone(5, 7, "#ff3ea5", 8, mat);
left.position.set(p.x - 3, p.y + 8, p.z);
right.position.set(p.x + 3, p.y + 8, p.z);
bottom.position.set(p.x, p.y + 3, p.z);
bottom.rotation.x = Math.PI;
helpers.addToScene(left);
helpers.addToScene(right);
helpers.addToScene(bottom);
```

---

## 7) `spawn_landmark`: famous buildings by name

When you ask for a recognizable monument, the model emits `spawn_landmark`
rather than hand-building it. The interpreter fuzzy-matches the `kind` (so
"Taj Mahal", "taj", "TAJ_MAHAL", and "spawn a taj mahal" all resolve), then
drops a procedural low-poly mesh into the world. By default it lands ~30 m in
front of the player along the camera direction; pass explicit `near` coords to
place it elsewhere.

Supported `kind` values (from `src/landmarks.js`):

| `kind` | Landmark |
| --- | --- |
| `taj_mahal` | Taj Mahal (marble platform, four minarets, onion dome, gold finial) |
| `eiffel_tower` | Eiffel Tower (four slanted iron legs, two decks, spire) |
| `statue_of_liberty` | Statue of Liberty (octagonal pedestal, copper figure, emissive torch) |
| `pyramid` | Great Pyramid (stone base, 4-sided cone, entrance recess) |
| `stonehenge` | Stonehenge (ring of uprights with lintels) |
| `big_ben` | Big Ben (stone tower, four clock faces, spire) |
| `skyscraper` | Glass skyscraper (glowing core, banded floors, antenna) |
| `lighthouse` | Lighthouse (red/white stripes, glass lantern, emissive lamp) |
| `windmill` | Windmill (whitewashed body, conical roof, four sails) |
| `obelisk` | Obelisk (sandstone shaft, pyramidal cap, glyph stripes) |

Optional args: `scale` (default 1, clamped to `[0.2, 8]`) and `colorAccent`
(a hex override for the landmark's accent material).

Example action:

```json
{ "type": "spawn_landmark", "kind": "taj_mahal", "near": "player", "scale": 1 }
```

---

## 8) Parallel prompt decomposition

Big multi-part prompts get faster by fanning out. The system prompt instructs
the agent to use its built-in **`Task` tool** to dispatch independent
sub-tasks in parallel (one `generalPurpose` subagent per slice), each returning
a JSON fragment like `{ "actions": [ ... ] }`. The parent merges all the
fragments into the single final `{ narration, actions }` object -- the
interpreter has no idea subagents were involved.

The agent parallelizes when the prompt clearly splits into 3+ independent
effects (a list joined by "and"), and emits JSON directly for simple
single-effect prompts (subagent spin-up of ~5-10 s is not worth it for trivial
asks). This is why the `/prompt` timeout is a generous 120 s, and why the
bridge intentionally does **not** pass `--mode ask`/`--mode plan` (those modes
disable the `Task` tool).

A prompt that fans out nicely:

```text
spawn 8 t-rexes near me AND recolor every building midnight blue
AND change the sky to a thunderstorm AND drop confetti on me
```

---

## 9) Example prompt gallery

Anything below is a real, in-character ask the Game Master handles well. Mix
and match; chain effects with "and".

### Scenery and architecture

```text
build me a stone castle in front of me
park a pirate ship in front of me
encircle me with palm trees
build a concert stage with spotlights in front of me
drop an abstract marble sculpture in front of me
open a glowing purple portal in front of me
slap a giant neon "I LOVE VICE" sign on the nearest building
build a maze of walls around me
```

### Creatures (great with brains -- see NPC_BRAINS.md)

```text
spawn a giant lion in front of me
spawn a green alien in front of me
release a swarm of butterflies around me
spawn a ghost chasing me from behind
spawn 3 weird alien tourists with different personalities around me
give the lion a brain -- let it act intelligently
```

### Chaos and physics

```text
drop a thousand balls from the sky onto me
strike a giant glowing lightning bolt in front of me
freeze every car in the city in place
make every alien explode in a tiny confetti puff
drop a giant pink 18-wheeler in front of me
```

### Self / avatar

```text
change my t-shirt to green
give me purple hair and mirrored shades
make me giant
launch me 30 metres straight up
put me on the nearest rooftop
```

### Weather and sky

```text
make it midnight
make it rain hard over me
drown the city in thick pink fog
make the sky a synthwave sunset and the ocean neon purple
```

### Gameplay state

```text
give me 50 grand
max out my wanted level
freeze all the traffic
delete every car around me
spawn 20 pickups around here
```

---

## 10) Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| Pill shows **offline**; "Bridge offline" toast | The bridge is not running. Start it in a second terminal with `npm run bridge`. Confirm it printed `listening on http://localhost:5174`. |
| Toast: `agent CLI spawn failed` | The `agent` binary is not on your `PATH`. Install the Cursor Agent CLI, or set `CURSOR_AGENT_BIN` to its path, then restart the bridge. |
| Toast: `agent CLI exit <n>: ...` | The CLI ran but errored (often **not authenticated**). Authenticate the `agent` CLI and retry. The tail of stderr is shown to help. |
| Toast: `agent CLI timed out after 120s` | The request took too long (very large decomposition, or a slow machine). Try a simpler prompt or split it into a few asks. |
| Narration appears but nothing changed; `AI returned malformed JSON` | The model produced non-JSON. The bridge fails safe with a `toast` action instead of crashing; just resubmit. |
| Console warning: `no scene additions -- likely forgot addToScene` | A `run_code` action ran but did not add to the scene. Re-ask, or phrase the request so the build is explicit; the model normally self-corrects. |
| A spawn is invisible / underground | The object was placed below `y = 0` or off-screen. Re-ask -- the helpers default to `groundInFront` (y = 0). |
| Spawned creatures stand still | They have no brain or animator. Ask to "make the lions wander" or "give the lion a brain". |
| Frame rate drops after big spawns | You hit the perf budget. Use `delete_near`, "freeze all my spawned animals" (cancels animators), or lower the quality preset. See [`./PERFORMANCE.md`](./PERFORMANCE.md). |
| An action type is silently ignored | Unknown action types are skipped with a console warning by design; check the browser console. |

---

## 11) Security

The Game Master is a development tool that **executes model-authored
JavaScript inside your browser tab** (via `run_code`) with full access to the
running game. Treat it accordingly:

- The bridge binds to **localhost only**. Do not expose port 5174 to a network.
- `run_code` runs in your own tab. The system prompt forbids file writes, shell
  commands, and access to `window` / `document` / `localStorage` / `fetch`, and
  the CLI runs with `--sandbox enabled` -- but you are still running generated
  code locally. Only run the Game Master against an `agent` CLI and machine you
  trust.

For the full policy and how to report a vulnerability, see
[`../SECURITY.md`](../SECURITY.md).

---

## See also

- [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) -- the authoritative JSON
  contract, full action catalogue, and verbatim system prompts.
- [`./NPC_BRAINS.md`](./NPC_BRAINS.md) -- intelligent NPCs and `makeIntelligent`.
- [`./ARCHITECTURE.md`](./ARCHITECTURE.md) -- the system-level view.
- [`./PERFORMANCE.md`](./PERFORMANCE.md) -- frame budget and tuning.
- [`./EXTENDING.md`](./EXTENDING.md) -- adding new actions and helpers.
- [`../README.md`](../README.md) -- project overview and quick start.
