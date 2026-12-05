# VICE — Architecture Deep Dive

A guided tour of how **VICE** works under the hood, for engineers who want to
read, extend, or fork it. For the player-facing pitch see [`../README.md`](../README.md);
for the exact AI JSON contract see [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md).

---

## 1. Overview

VICE is two things bolted together:

1. A **pure static, build-free Three.js game** — an art-deco open world whose
   every texture, sound, building, dinosaur, and skyline is generated
   in-browser. No asset files, no bundler: serve the folder and it runs.
2. An **optional local AI layer** — a tiny Node HTTP bridge (`server/bridge.mjs`)
   that shells out to the Cursor `agent` CLI, powering the **AI Game Master** (a
   console that rewrites the world live) and **intelligent NPCs** (per-NPC
   persistent AI brains). With the bridge off, the AI features just go quiet.

The split matters: the static game executes no model-authored code (safe to host
anywhere); the AI layer only ever runs on `localhost`.

---

## 2. Runtime & module graph

`index.html` is the entry point. It declares an **importmap** pinning Three.js
to **r160** from a CDN (no local copy, no bundler):

```
"three": "https://unpkg.com/three@0.160.0/build/three.module.js"
```

It then loads `src/main.js`, which runs the loader animation, wires the quality
buttons, and — only after the user clicks **PLAY** — constructs
`new Game(canvas, { quality })` and calls `game.start()` (deferring the heavy
build keeps a cold tab from hanging on boot).

`Game` (in `src/game.js`) is the composition root: `index.html` -> `src/main.js`
-> `new Game(game.js)`, which constructs and ticks every subsystem below. The AI
layer (console + brains) is optional and bolts on at the bottom of the table.

| Concern | File(s) |
| --- | --- |
| Loop, camera, modes, quality presets | `src/game.js` |
| Procedural city / sky / ocean / lighting | `src/world.js` |
| On-foot character | `src/player.js` |
| Cars + ambient traffic | `src/vehicle.js`, `src/motorcycle.js` |
| Helicopters | `src/helicopter.js` |
| Crowd | `src/pedestrians.js` |
| Collectibles | `src/pickups.js` |
| GPU particles | `src/particles.js` |
| Dinosaurs | `src/dinos/herd.js`, `ground_large.js`, `ground_misc.js`, `flying.js` |
| Input / HUD / audio / math | `src/controls.js`, `src/ui.js`, `src/audio.js`, `src/utils.js` |
| Procedural landmarks | `src/landmarks.js` |
| AI Game Master | `src/agent_console.js`, `src/agent_actions.js`, `src/agent_helpers.js` |
| NPC brains | `src/npc_brains.js` |
| Local bridge | `server/bridge.mjs` |

---

## 3. The frame loop

`Game.start()` kicks off `requestAnimationFrame(this._tick)`. Each `_tick` reads
the `THREE.Clock` delta and **clamps it** (`const dt = Math.min(0.05, raw)`, so
one long frame can't integrate everything too far and spiral), calls `update(dt)`
then `render()`, and every ~1.5 s feeds the measured FPS to
`_maybeAdaptQuality(fps)`.

`Game.update(dt)` runs subsystems in a deliberate order:

```
input/look -> camera-toggle(C) -> respawn(R) -> enter/exit(F)
  -> player.update  OR  drivingVehicle.update (+ smoke/exhaust/sparks/run-over)
  -> traffic[].updateAI        (skipped when game._trafficFrozen)
  -> pedestrians.update(dt, playerPos)
  -> particles.update(dt)
  -> helicopterPatrol.update(dt)
  -> dinos.update(dt, playerPos)
  -> interpreter._getHelpers()._tickAnimators(dt)   (AI run_code animators)
  -> brainSystem.update(dt)                          (NPC intents + bubbles)
  -> dinos.squashNear (Compy splat) -> pickups.update -> fireflies
  -> updateCamera(dt) -> ocean uTime += dt -> updateHud(dt)
  -> wanted decay -> cash drip -> input.endFrame()
```

Both AI ticks are **optional-chained** so the loop is safe before the AI layer
is ever touched. `updateHud(dt)` throttles the minimap redraw to ~12 fps (every
0.085 s) and advances `timeOfDay` (a full day = 8 minutes).

### Quality presets & adaptive render-scale

The constructor picks a budget from a `PRESETS` table keyed by `low`/`med`/`high`:

| Preset | pixelRatio | renderScale | shadows | AA | peds | traffic | dinos (gnd/fly) | initial brains |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| low | 0.75 | 0.85 | off | off | 10 | 4 | 6 / 3 | 2 |
| med | 1.0 | 1.0 | on | off | 16 | 6 | 12 / 5 | 3 |
| high | 1.0 | 1.0 | on | on | 22 | 8 | 20 / 8 | 4 |

`maxIntelligent` is **4** in every preset (only the *initial* enrolment varies).
On top of the preset, `_maybeAdaptQuality` reacts to live FPS — below 30 it drops
`renderScale` by 0.1 (floor 0.55), above 55 it nudges it up by 0.05 (ceiling 1.0)
— and `onResize()` sizes the WebGL buffer to `innerWidth * renderScale` while CSS
keeps the canvas fullscreen.

---

## 4. Procedural world generation

`buildWorld(scene, seed = 1337)` in `src/world.js` builds the entire
environment and returns `{ sky, ocean, sun, layout, obstacles }`. Everything is
seeded through `makeRng(seed)` from `utils.js` so the city is deterministic.

### City grid math

The `CITY` constants define the grid:

```
blockSize = 60   roadWidth = 14   gridSize = 5
cell      = blockSize + roadWidth                 // 74 m per cell
worldHalf = (gridSize * cell) / 2                 // computed extent
beachStart= worldHalf - roadWidth * 0.5           // z >= this is beach/sea
```

`makeLayout(rng)` walks a `gridSize x gridSize` grid, computes each block centre
`{cx, cz}` (skipping blocks that intrude on the beach), and emits road-centreline
`nodes`. `makeGround` lays the ground plane, road meshes, and per-block sidewalk
rings; `makeBuildings` fills each block with a 2x2 sub-grid of boxes (random
height, occasional empty lot, optional cornice / rooftop AC / neon sign) and
pushes an **AABB obstacle** `{ x, z, hw, hd, h, mesh }` per building — that
`mesh` reference is what lets the AI Game Master mutate a specific building later.

### Sky & ocean (shaders)

- **Sky** (`makeSky`): a back-side sphere with a `ShaderMaterial`. The fragment
  shader does a three-stop vertical gradient (`horizonColor` -> `midColor` ->
  `topColor`), adds a `pow()`-based sun glow toward `sunDir`, plus faint sine
  banding for the vaporwave look. Colors are uniforms, so `recolor_sky` and
  `helpers.setSky` just `.set()` them live.
- **Ocean** (`makeOcean`): a `PlaneGeometry` + `ShaderMaterial` whose vertex
  shader sums three sine waves into `position.y` and whose fragment shader
  blends `uColor1`/`uColor2` with spec + shimmer. It animates because the loop
  increments `world.ocean.material.uniforms.uTime.value += dt` each frame.

`makeBeach` adds a sand plane; lighting is a `HemisphereLight` + shadow-casting
`DirectionalLight` "sun" (tight 1024x1024 shadow map) + pink fill light + `FogExp2`.

**No asset files:** every texture (`makeWindowsTexture`, `makeRoadTexture`,
`makeSidewalkTexture`, `makeSandTexture`) is drawn to a `<canvas>` and wrapped in
`THREE.CanvasTexture`; audio is synthesized at runtime by `src/audio.js`.

### Shared-singleton pattern

To keep draw calls and GPU memory low, geometry and materials are shared
aggressively via lazily-initialised module singletons:

- `getPalmShared()` / `getLampShared()` — one geo+mat set for all palms / lamps.
- `getNeonMats(hex)` — neon glow/halo materials memoised per color.
- Buildings share a small palette (`sharedSideMats`, `sharedWallMats`, `sharedCorniceMats`, one `sharedRoofMat`); roads use two cloned textures + two materials.

Because materials are shared, any code that recolors must **clone first** — see
`ActionInterpreter._applyMatColor` and `helpers.recolor`, which both clone the
material before mutating `.color` so the whole city doesn't change at once.

---

## 5. Entities & performance budget

Every entity family follows the same three performance disciplines:

1. **Shared geo/mat singletons.** `vehicle.js` `getShared()` collapses ~13
   materials x N cars to ~13 total; body paint is the only per-color material,
   memoised in a `bodyMats` Map by `getBodyMat(color)`. `pedestrians.js`
   `getShared()` keeps one geometry set + a `materialsByColor` map; `landmarks.js`
   uses a `_matCache` + per-kind geometry buckets.
2. **Distance culling.** `PedestrianCrowd.update` uses squared-distance gates:
   beyond `ANIM_DIST` (80 m) peds stop animating, beyond `VISIBLE_DIST` (180 m)
   `group.visible = false`, beyond `RECYCLE_DIST` (220 m) they recycle to a fresh
   sidewalk near the player. `DinoHerd.update` passes `playerPos` so each dino
   culls its own animation.
3. **No shadows on cheap/ambient stuff.** `TrafficCar` disables
   `castShadow`/`receiveShadow` on its chassis (most of the savings on a 30+ car
   scene); pedestrians drop shadows wholesale; helper-built objects default
   shadows off via `killShadows`.

Counts scale with the quality preset (see the table in §3). Pedestrians are
also hard-capped at `MAX_PEDS = 20` regardless of what the caller requests.

**Particles** (`src/particles.js`) are a separate, allocation-free system: one
pooled `_Emitter` per effect (`smoke`, `impact`, `exhaust`, `fireflies`,
`confetti`), each a `THREE.Points` cloud on a shared point-sprite `ShaderMaterial`,
recycling dead slots in `Float32Array` ring buffers sized from `particlesMax`.
Emitters: `emitTireSmoke`, `emitImpact`, `emitExhaust`, `emitFireflies`, `emitConfetti`.

---

## 6. The AI Game Master

This is the "type anything and the world obeys" feature. End-to-end:

```
console (`)  --POST /prompt {prompt,context}-->  server/bridge.mjs  --spawn-->
  `agent` CLI (Opus-class, JSON only)  --{narration, actions[]}-->
  ActionInterpreter.apply()  -->  live Game mutation + per-action results
```

**Console** (`AgentConsole` in `src/agent_console.js`). Backtick toggles it;
keydowns are captured so gameplay keys don't leak through while typing.
`submit()` POSTs `{ prompt, context }` to `/prompt`, where `context` comes from
`Game._agentContext()` (player position, mode, nearest-building index, cash,
wanted — advisory). History persists to `localStorage`; a `/health` poll drives
the online/offline pill.

**Bridge** (`server/bridge.mjs`). A zero-dependency `node:http` server on `:5174`;
`handlePromptRequest` builds the user prompt, then `runCursorAgent` -> `spawnAgentCli`:

```
agent --print --output-format json --model <MODEL> \
      --force --sandbox enabled --trust  "<system prompt>\n\n---\n\n<user prompt>"
```

`MODEL` is `claude-opus-4-7-thinking-max-fast`; the binary is `agent` (override
via `CURSOR_AGENT_BIN`). The system prompt is **not** hardcoded — at boot
`loadSystemPrompt()` lifts the fenced block under `## 5) System prompt (verbatim)`
straight out of `AGENT_PROTOCOL.md` (with a compact fallback). The CLI returns a
JSON envelope; the bridge unwraps the assistant text and parses it with a
forgiving, string-aware extractor (`stripCodeFences` -> `extractFirstJsonObject`)
+ `validateResponseShape`, degrading malformed output to a `toast` rather than
crashing. The `/prompt` timeout is **120 s**, to allow parallel `Task`
decomposition to spin up.

**Interpreter** (`ActionInterpreter` in `src/agent_actions.js`). `apply()` is
the single, defensive entry point: it dispatches each action to a `_do_<type>`
handler inside try/catch and returns a `{type, ok, error?, data?}` per action —
it never throws. The catalogue (full table in
[`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) §3) groups into:

- **Spawns** — `spawn_pedestrians`, `spawn_vehicles`, `spawn_dinosaurs`, `spawn_pickups`, `spawn_landmark`.
- **World mutation** — `recolor_building`, `recolor_sky`, `recolor_ocean`, `set_fog`, `set_time`, `disable_traffic`/`enable_traffic`.
- **Player** — `teleport_player`, `teleport_to_rooftop`, `set_player_scale`, `set_player_speed`, `boost_jump`, `recolor_player_part`.
- **Game state / FX** — `give_cash`, `set_wanted`, `set_camera_distance`, `confetti`, `impact`, `delete_near`, `toast`/`unknown_request`.
- **Escape hatch** — `run_code`.

**`run_code` + `agent_helpers.js`.** For anything the catalogue can't express,
the agent emits `run_code` with a JS string. `_do_run_code` compiles it via
`new Function("game", "THREE", "helpers", ...)` in an IIFE, runs it, and diffs
`scene.children.length` to warn when code "ran but added nothing" (a forgotten
`addToScene`). `helpers` is the ~100-function library from `createHelpers(game)`:
world queries, geometry builders (`cube`, `sphere`, `onionDome`, `minaret`,
`text3D`, …), placement (`addToScene`, `placeFacing`), mutation (`setSky`,
`teleport`, `freezeTraffic`), effects, bulk iterators (`eachBuilding`,
`eachVehicle`), a tagging registry (`tag`/`findByTag`/`allTagged`) so later
prompts find earlier spawns, and an **animator** system (`spin`, `bob`, `wander`,
`orbit`, `chase`, `float`, `gravity`) driven each frame by `_tickAnimators(dt)`.

**Parallel decomposition.** The system prompt tells the agent to split a
multi-part request into independent `Task` subagents, each returning a JSON
action fragment that the parent merges into one response. The interpreter never
knows subagents were used — it just sees the merged `actions` array.

---

## 7. Intelligent NPCs

`BrainSystem` (`src/npc_brains.js`) gives individual NPCs an AI-driven inner
life. Each intelligent NPC owns its **own persistent Cursor Agent session**:

```
BrainSystem.update(dt)  -- per NPC, every ~22 s when due -->  POST /brain
   body: { npc:{id,name,personality,kind,position,intent,mood,
                distanceToPlayer, nearby[], memory[]}, world{}, sessionId? }
        |
   bridge.handleBrain -> runBrainAgent(..., sessionId)
        |   first tick: no sessionId (system prompt prepended, CLI mints id)
        |   later ticks: agent --resume <sessionId>  (prompt = just the tick body)
        v
   {intent:{intent,target?,mood?,say?}, sessionId}  -> _applyResponse
```

Key mechanics:

- **One session per NPC.** The bridge captures `session_id` from the CLI
  envelope and returns it; `_applyResponse` stores it and sends it back next
  tick, so the NPC's personality and memory accumulate. `/brain` is fail-soft —
  always 200 (`{intent:null}` on trouble), so a bad tick just keeps the previous
  intent. The brain prompt comes from `AGENT_PROTOCOL.md` §7.5; its timeout is
  **60 s** and it forbids `Task` subagents to stay snappy.
- **Strict FIFO cap.** The registry is an insertion-ordered `Map` hard-capped at
  `maxBrains` (default **4**, from the preset's `maxIntelligent`); `addBrain`
  **always succeeds**, `_evict`ing the oldest entry at cap. `_maybeSchedule`
  also caps in-flight calls by `maxConcurrent` and applies a per-brain
  `failureBackoff` (each request has its own `AbortController`) — bounding
  concurrent `agent` subprocesses on a laptop.
- **Owned vs borrowed eviction.** An `owned: true` brain (creatures spawned via
  `run_code`) is removed from the scene on eviction; an `owned: false` brain (a
  game pedestrian enrolled via `Game._enrollInitialIntelligentNPCs`) just loses
  its brain and reverts to procedural wandering. While brain-owned, a ped's
  `userData.brainOverride` tells `PedestrianCrowd.update` to skip its built-in
  wander so the two don't fight.
- **Intent vocabulary** (`VALID_INTENTS`): `idle`, `wander`, `walk_to`,
  `follow_player`, `flee_player`, `dance`, `observe`, `chase_target`, `sit`,
  `jump` — executed procedurally between ticks in the allocation-free
  `_executeIntent` hot path.
- **Speech bubbles.** A `say` line + `mood` (`VALID_MOODS` tints the border) is
  rendered as a pooled `<div class="npc-bubble">` and projected to screen each
  frame in `_updateBubbles`, hidden when behind the camera or expired (~5 s).

---

## 8. Security model

This is the reason the design is shaped the way it is:

- **`run_code` executes model-authored JavaScript in your browser tab** with
  full access to `game`. The system prompt forbids
  `window`/`document`/`localStorage`/`fetch` and advises a ~40-mesh budget, but
  that's *advisory* — the only hard guardrail is that errors are caught into a
  toast. Run the AI Game Master only with prompts you trust.
- **The bridge runs the `agent` CLI locally**, bound to `localhost:5174`
  (`--sandbox enabled`; prompts forbid file/shell/git). Don't expose the port —
  the meaningful boundary is that it's your own machine.
- **The static game alone runs no model code.** Without the bridge the console
  shows "offline" and brains stay quiet — so the static build (the live demo) is
  safe to host anywhere.

---

## 9. Extending VICE

- **Add a vehicle kind.** Extend `src/vehicle.js` (or `src/motorcycle.js`, which
  shares the `Vehicle` API); add geometry to `getShared()` and, if needed, a
  color to `CAR_COLORS`. Let the AI spawn it via `_do_spawn_vehicles`.
- **Add a dinosaur.** Add a builder + species to a `src/dinos/` file
  (`ground_large.js`/`ground_misc.js`/`flying.js`) and a weight to
  `GROUND_WEIGHTS`/`FLYING_WEIGHTS` in `herd.js`. Once the name is in a `KINDS`
  array, `_kindToCtor` routes AI spawns automatically.
- **Add a landmark.** Add a builder + name to `KINDS` in `src/landmarks.js`
  (reuse the `_matCache` / per-kind bucket pattern) and teach `resolveKind` to
  recognise it; `spawn_landmark` then works unchanged.
- **Add an AI action.** Add a `_do_<type>` method to `ActionInterpreter` and
  document the `type` in [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) §3.
- **Add a `run_code` helper.** Add it inside `createHelpers` (`agent_helpers.js`)
  and the returned dictionary; list it in the protocol doc's §5 helpers menu.

> **The golden rule:** the console, the bridge, and the interpreter all speak
> the contract in `AGENT_PROTOCOL.md`. The bridge literally reads its system
> prompts out of that file at boot, so **keep `AGENT_PROTOCOL.md` in sync** with
> any action, helper, or brain-protocol change — otherwise the agent and the
> interpreter will disagree.
