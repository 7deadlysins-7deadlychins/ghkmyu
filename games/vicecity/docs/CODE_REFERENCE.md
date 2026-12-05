# VICE — Code Reference

The module-level API/source reference for **VICE**, a neon GTA-Vice-City-style
open world built on [Three.js](https://threejs.org/). The whole game ships as
plain ES modules loaded from [`../index.html`](../index.html) via an
[importmap](https://developer.mozilla.org/docs/Web/HTML/Element/script/type/importmap)
that pins Three.js to **r160** from a CDN — there is **no build step**, no
bundler, and no asset files.

This document is a per-module map of exported symbols, key methods, and wiring.
For the high-level design and data-flow narrative see
[`./ARCHITECTURE.md`](./ARCHITECTURE.md); for the AI Game Master and its JSON
action contract see [`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md) and
[`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md); for the per-NPC brain engine see
[`./NPC_BRAINS.md`](./NPC_BRAINS.md); and for how to add features see
[`./EXTENDING.md`](./EXTENDING.md). The player-facing overview lives in
[`../README.md`](../README.md).

> All signatures below were read from the source. Coordinate convention across
> the codebase: the ground plane is XZ, up is +Y, and (for vehicles, bikes,
> helicopters, and fliers) forward is `(-sin(heading), 0, -cos(heading))`, i.e.
> `heading = 0` faces `-Z`. Pedestrians and ground dinos use the +Z-forward
> convention `(sin(h), 0, cos(h))`; this is called out per module.

---

## Module map

| File | Responsibility |
| --- | --- |
| `src/main.js` | Browser entry point: loader, quality picker, error overlay, deferred `Game` boot. |
| `src/game.js` | Central orchestrator and main loop: owns renderer/scene/camera + every subsystem. |
| `src/world.js` | Procedural city: block/road grid, sky + ocean shaders, lights, shared geo/mat pools. |
| `src/landmarks.js` | Famous-landmark library (Taj Mahal, Eiffel, ...) for the AI `spawn_landmark` action. |
| `src/particles.js` | Pooled point-sprite particle system (smoke, sparks, exhaust, fireflies, confetti). |
| `src/player.js` | On-foot player avatar: camera-relative movement, collision, walk-cycle, recolorable parts. |
| `src/vehicle.js` | Drivable `Vehicle` + ambient `TrafficCar`; shared GPU resource pool, bicycle-model steering. |
| `src/motorcycle.js` | Drivable two-wheeler mirroring the `Vehicle` API with aggressive lean. |
| `src/helicopter.js` | Ambient orbiting helicopters with spinning rotors + blinking nav light. |
| `src/pedestrians.js` | Sidewalk crowd: waypoint wander, distance culling/recycling, run-over despawn. |
| `src/pickups.js` | Collectible spinning neon star pickups with culling, billboarding, respawn waves. |
| `src/controls.js` | Keyboard + pointer-lock input manager (held keys, just-pressed edges, mouse deltas). |
| `src/ui.js` | DOM HUD (status, speedo, health/armor, cash, stars, clock, toasts) + canvas minimap. |
| `src/audio.js` | Procedural WebAudio engine: RPM engine drone, synthwave loop, blip/impact one-shots. |
| `src/utils.js` | Shared math: rng, damp, clamp/lerp, AABB + circle-vs-AABB collision, disposer. |
| `src/agent_console.js` | In-game AI Game Master prompt console (backtick to open) talking to the bridge. |
| `src/agent_actions.js` | `ActionInterpreter`: applies AI JSON actions to the live game (+ `run_code` hatch). |
| `src/agent_helpers.js` | `createHelpers(game)`: the `run_code` standard library of builders/animators/queries. |
| `src/npc_brains.js` | `BrainSystem`: per-NPC persistent AI brains, intent execution, speech bubbles. |
| `src/dinos/herd.js` | `DinoHerd`: weighted spawn of ground + flying dinos, per-frame tick, minimap blips. |
| `src/dinos/ground_large.js` | Large ground dinos (T-Rex, Brachiosaurus, Triceratops) as articulated rigs. |
| `src/dinos/ground_misc.js` | Medium/small ground dinos (Stego, Anky, Raptor, Para, Compy). |
| `src/dinos/flying.js` | Flying pterosaurs (Pteranodon, Quetzalcoatlus, Microraptor) orbiting the city. |
| `server/bridge.mjs` | Node HTTP bridge to the Cursor `agent` CLI (`POST /prompt`, `POST /brain`, `GET /health`). |

---

## Core / Loop

### `src/main.js`

**Purpose.** Browser entry point and boot sequence. Runs the loader animation,
wires the quality picker and start screen, installs an on-screen error overlay,
and constructs the `Game` only after the user clicks **PLAY** (deferred so a cold
start cannot hang the page). Also silences engine audio when the tab is hidden.

**Exports.** None — this is the top-level script loaded by `index.html`.

**Key behavior.**
- `boot()` — async; steps the loader bar through flavor strings, then reveals the
  start screen.
- `showError(label, detail)` — appends a row to the `#errlog` overlay; wired to
  `window` `error` and `unhandledrejection` events.
- On PLAY: `game = new Game(canvas, { quality: chosenQuality })` then
  `game.start()`, guarded by try/catch that surfaces boot failures.
- `visibilitychange` -> `game.audio?.silenceEngine?.()` when hidden.

**Notes.** `chosenQuality` defaults to `"low"` and is set by `.q-btn` clicks.
`yieldToBrowser()` double-rAF lets the UI repaint before the heavy `Game`
construction runs.

---

### `src/game.js`

**Purpose.** The composition root and per-frame tick. Owns the renderer, scene,
camera, and every subsystem (world, player, vehicles, traffic, pedestrians,
pickups, particles, helicopters, dinos, UI, audio), runs the on-foot vs driving
update/render loop with adaptive quality and camera follow, and wires in the AI
Game Master console (`ActionInterpreter` + `AgentConsole`) and the NPC
`BrainSystem`.

**Exports.**

```js
export class Game { constructor(canvas, { quality = "low" } = {}) }
```

`quality` is one of `"low" | "med" | "high"`; each selects a `PRESETS` budget
(pixel ratio, render scale, shadows, antialias, and counts for pedestrians,
traffic, pickups, helicopters, particles, ground/flying dinos, and intelligent
NPC caps).

**Key methods / API.**

```js
start()                  // show HUD, start audio, request pointer lock, kick rAF loop
stop()                   // cancelAnimationFrame
update(dt)               // master per-frame step (input, mode logic, all subsystems, HUD)
render()                 // renderer.render(scene, camera)
spawnVehicles()          // sparse parked cars/bikes on blocks (capped by quality)
spawnTraffic()           // sample N lanes and place ambient TrafficCars
onResize()               // resize render target to innerWidth*renderScale; fix camera aspect
enterVehicle(v)          // switch to MODE_DRIVE, hide player, set HUD
exitVehicle()            // switch to MODE_FOOT, drop player at v.getExitPosition()
findNearestVehicle(max)  // nearest parked Vehicle within max metres (for the F prompt)
bumpWanted(amount = 1)   // raise wanted level (max 5), reset decay timer
updateCamera(dt)         // third/first-person spherical follow with smoothing
updateHud(dt)            // speedo/health/armor/clock + throttled minimap redraw
```

Internal helpers worth knowing: `_tick` (arrow-bound rAF callback; clamps `dt` to
`0.05`), `_maybeAdaptQuality(fps)` (drops/raises `renderScale` on sustained
low/high FPS), `_agentContext()` (state snapshot sent with each AI prompt), and
`_enrollInitialIntelligentNPCs()` (promotes a few pedestrians to AI brains).

**Notes.** The `AgentConsole.onActions` callback runs `this.interpreter.apply(...)`
and feeds results back via `agentConsole.recordResults(...)`. Per frame the loop
also calls `this.interpreter?._getHelpers?.()?._tickAnimators?.(dt)` (drives
`run_code` animators) and `this.brainSystem?.update?.(dt)`. Traffic is skipped
when `this._trafficFrozen` (toggled by the `disable_traffic`/`enable_traffic`
actions). `timeOfDay` advances on an 8-minute day; `_trafficFrozen`, `wanted`,
`cash`, `mode`, `drivingVehicle` are read by the interpreter and helpers.

---

## World & Rendering

### `src/world.js`

**Purpose.** Procedural city generator. Builds the block/road grid, the sunset
sky and animated ocean `ShaderMaterial`s, the beach, lighting + shadows, and the
shared-singleton geometry/material pools (windows, roads, palms, lamps, neon
signs) that keep draw calls low. Everything is generated in-browser; there are no
asset files.

**Exports.**

```js
export const CITY        // { blockSize, roadWidth, gridSize, worldHalf, beachStart, cell }
export function buildWorld(scene, seed = 1337)
```

`CITY` is the tunable city geometry. `blockSize`/`roadWidth`/`gridSize` are
authored; `cell`, `worldHalf`, and `beachStart` are computed at module load.

`buildWorld` adds lights, sky, ocean, beach, ground/roads/sidewalks, buildings,
palms, and lamps to `scene`, then returns:

```js
{ sky, ocean, sun, layout, obstacles }
```

- `layout` = `{ blocks: [{cx, cz, ix, iz}], nodes: [{x, z}] }`.
- `obstacles` = building AABBs `{ x, z, hw, hd, h, mesh }` used by player/vehicle
  collision, the minimap, and the AI interpreter/helpers.

**Notes.** Internal builders (`makeSky`, `makeOcean`, `makeBuildings`,
`scatterPalms`, `scatterLamps`, ...) are module-private. Geometry/material reuse
is aggressive: neon signs, palms, and lamps share lazily built singletons
(`getNeonMats`, `getPalmShared`, `getLampShared`); roads use two textures + two
materials total; buildings share four window textures and per-color wall
materials. The ocean is animated by `game.js` bumping
`world.ocean.material.uniforms.uTime`. Toggling headlights or recoloring shared
materials affects every instance (intentional global day/night behavior).

---

### `src/landmarks.js`

**Purpose.** A library of famous procedural landmarks for the AI Game Master's
`spawn_landmark` action. Each landmark is built from primitives only
(Box/Cylinder/Cone/Sphere/Lathe) and reuses per-kind singleton geometries and a
keyed `MeshLambertMaterial` cache so spawning ten of one landmark does not
balloon GPU memory. No mesh casts/receives shadows.

**Exports.**

```js
export const KINDS  // ["taj_mahal","eiffel_tower","statue_of_liberty","pyramid",
                    //  "stonehenge","big_ben","skyscraper","lighthouse","windmill","obelisk"]
export function resolveKind(name)            // fuzzy name -> canonical kind | null
export function spawnLandmark(scene, kind, opts = {})
```

`spawnLandmark` opts: `{ x = 0, z = 0, heading = 0, scale = 1, colorAccent? }`.
Returns `{ group, kind, dispose() } | null`.

**Key API.**
- `resolveKind(name)` accepts pretty names ("Taj Mahal"), snake_case, partial
  substrings, and a table of nicknames ("paris" -> `eiffel_tower`, "giza" ->
  `pyramid`, ...).
- `spawnLandmark(...)` resolves the kind, runs the matching builder (guarded by
  try/catch), positions/scales/strips shadows, adds to scene, returns a handle.

**Notes.** Called by `ActionInterpreter._do_spawn_landmark`. Per-kind builders
(`_buildTajMahal`, `_buildEiffel`, ...) live in the `_BUILDERS` dispatch table.
Shared geometry buckets are keyed by kind (`_getShared`), materials by full
visible state (`_makeMat`).

---

### `src/particles.js`

**Purpose.** A pooled, allocation-light GPU particle engine with custom
point-sprite shaders and per-type emitters. Dead slots are recycled so the hot
path never allocates; emitter budgets scale with the quality preset.

**Exports.**

```js
export class ParticleSystem { constructor(scene, { maxParticles = 600 } = {}) }
```

(The internal `_Emitter` class is module-private.)

**Key methods / API.**

```js
update(dt)                              // advance + upload all emitters
emitTireSmoke(position, velocityHint?)  // 2-4 soft smoke puffs
emitImpact(position, color = 0xffaa55, count = 10) // additive spark burst
emitExhaust(position, headingVec)       // single puff drifting behind a car
emitFireflies(centerPos, radius = 30)   // 1-2 pulsing additive motes
emitConfetti(position, color = 0xff3ea5)// 18-piece square-sprite burst
dispose()
```

**Notes.** Constructed by `game.js` with `maxParticles = quality.particlesMax`;
budgets per emitter (smoke/impact/exhaust/fireflies/confetti) are derived by
scaling against a 600 baseline. `game.js` drives the gameplay emitters (tire
smoke, exhaust, impacts, fireflies, confetti on pickups); `agent_helpers.confetti`
/ `impact` and the `confetti`/`impact` actions reuse these emitters. Each emitter
owns one `THREE.Points` with `DynamicDrawUsage` buffers and `frustumCulled =
false`.

---

## Player & Vehicles

### `src/player.js`

**Purpose.** The on-foot player avatar. Builds a low-poly humanoid and drives
camera-relative walk/run movement with acceleration, friction, and
circle-vs-AABB building collision, plus a simple leg/arm walk cycle. Exposes
named body-part handles for AI recoloring.

**Exports.**

```js
export class Player { constructor(scene) }
```

**Key methods / API.**

```js
setHidden(hidden)                          // toggle group.visible (used when driving)
update(dt, input, cameraYaw, obstacles)    // move + collide + animate
```

`input` is `{ axisX, axisZ, sprint }` in camera-relative space; `obstacles` is
`world.obstacles`.

**State.** `position`, `velocity`, `heading`, `cameraYaw`, `cameraPitch`,
`cameraDist`, `health`, `armor`, `alive`, `walkMult`, `runMult`, `group`, `legs`,
`arms`, `totalHeight`, and `parts` = `{ body, head, hair, shades, legs, arms }`
(the recolor targets used by `recolor_player_part`).

**Notes.** Movement constants `WALK`/`RUN`/`ACCEL`/`FRICTION`/`TURN_SPEED`/`RADIUS`
are module-local. `update()` multiplies the base speed by `this.walkMult` /
`this.runMult`. Note the AI action `set_player_speed` currently writes
underscore-prefixed fields (`_walkMult`/`_runMult`/`_speedMult`) which
`Player.update()` does not read — see the gotcha in `agent_actions.js` below.

---

### `src/vehicle.js`

**Purpose.** Drivable cars and ambient traffic. `Vehicle` implements
bicycle-model steering with throttle/brake/handbrake/boost, building collision,
wheel spin, and body lean; `TrafficCar` is a subclass that auto-cruises a fixed
lane. All instances share one pool of geometries and materials (body paint keyed
per color) to keep draw calls low.

**Exports.**

```js
export const CAR_COLORS                     // palette of hex car colors
export class Vehicle { constructor(scene, opts = {}) }
export class TrafficCar extends Vehicle { constructor(scene, opts) }
```

`Vehicle` opts: `{ x, z, heading, color, kind }` where `kind` is
`"convertible" | "coupe" | ...`. `TrafficCar` opts add `{ axis: "x"|"z",
dirSign: +1|-1, lanePos }`.

**Key methods / API.**

```js
update(dt, input, obstacles)   // input: {throttle,-1..1; steer,-1..1; brake,0..1; handbrake; boost}
enter(player)                  // set driver
exit()                         // clear driver, return it
getExitPosition()              // world point beside the car to drop the player
distanceTo(pos)                // group distance to a Vector3
resetUpright()                 // un-flip after a roll (R key)
setHeadlights(on)              // mutate shared emissive intensity (affects all cars)
// TrafficCar:
updateAI(dt, obstacles)        // cruise the assigned lane, wrap at +/-1200
```

**State.** `position`, `velocity`, `heading`, `speed`, `steer`, `maxFwdSpeed`,
`maxRevSpeed`, `engineAccel`, `brakeDecel`, `coastDecel`, `steerMax`,
`wheelbase`, `wheels` (each `{ mesh, spin, front, side, x, z }`), `driver`,
`kind`, `group`.

**Notes.** `getShared()`/`getBodyMat(color)` lazily build the singleton resource
pool; only body paint and emissive head/tail lights use `MeshStandardMaterial`,
everything else is cheap `MeshLambertMaterial`. `TrafficCar` disables shadow
cast/receive on its chassis (the bulk of the savings in a 30+ car scene). The
`wheels` shape is exactly what `game.js`'s tire-smoke code expects
(`v.wheels?.filter(w => !w.front)`).

---

### `src/motorcycle.js`

**Purpose.** A drivable two-wheeler that mirrors `Vehicle`'s public API but is
quicker and leans aggressively into turns with wheelie/stoppie pitch. Builds a
rider that toggles visible on mount, and shares one pool of pre-rotated
geometries and materials across every bike.

**Exports.**

```js
export class Motorcycle { constructor(scene, opts = {}) }
```

opts: `{ x, z, heading, color, kind = "motorcycle" }`. Imports `CAR_COLORS` from
`vehicle.js`.

**Key methods / API.** Same surface as `Vehicle`:
`update(dt, input, obstacles)`, `enter(player)`, `exit()`, `getExitPosition()`,
`distanceTo(pos)`, `resetUpright()`, `setHeadlights(on)`. Also exposes
`.group/.position/.velocity/.heading/.speed/.steer/.wheels/.driver/.maxFwdSpeed`.

**Notes.** Tuned faster/leaner than the car (`maxFwdSpeed = 42`, `steerMax = 0.7`,
`wheelbase = 1.7`) with a smaller collision radius so bikes thread between
obstacles. `getMotoShared()`/`getMotoBodyMat()` follow the same singleton pattern
as `vehicle.js`. The rider group is built once and shown/hidden on `enter`/`exit`.
Spawned interchangeably with `Vehicle` by `game.spawnVehicles()` and the
`spawn_vehicles` action.

---

## Entities

### `src/pedestrians.js`

**Purpose.** The sidewalk crowd. Spawns low-poly humanoids that wander block
sidewalks via waypoints, using shared geometry/material pools and distance-based
animation, visibility, and recycling to stay cheap.

**Exports.**

```js
export class Pedestrian { constructor(scene) }
export class PedestrianCrowd { constructor(scene, layout, count = 60) }
```

**Key methods / API.**

```js
// Pedestrian
setWaypoint(x, z)
update(dt)                 // steer toward target, self-heal a new waypoint, animate
dispose()

// PedestrianCrowd
update(dt, playerPos)      // per-ped cull/anim/recycle around the player
despawnNear(pos, radius)   // remove peds within radius; returns count removed
count()
dispose()
```

`Pedestrian` uses +Z-forward (`fwd = (sin h, 0, cos h)`).

**Notes.** Count is hard-capped at `MAX_PEDS = 20` regardless of the requested
value. `update` uses squared-distance thresholds for visibility cull
(`VISIBLE_DIST`), animation gate (`ANIM_DIST`), and recycling (`RECYCLE_DIST`).
Peds whose group has `userData.brainOverride === true` are skipped by the built-in
wander so the `BrainSystem` can drive them. `despawnNear` powers run-over kills in
`game.js`. The AI `spawn_pedestrians` action and `delete_near` reach directly into
`crowd.peds`.

---

### `src/pickups.js`

**Purpose.** Collectible spinning, bobbing neon star pickups. Scatters stars on
block sidewalks (shared star/halo geometry + materials), culls by distance,
billboards the halo toward the player, detects collection, and reports collected
stars so the game can award cash and trigger respawns.

**Exports.**

```js
export class PickupSystem { constructor(scene, layout, { count = 35, seed = 7777 } = {}) }
```

**Key methods / API.**

```js
update(dt, playerPos)   // animate + collect; returns [{ value, position }] of newly collected
remaining()             // number of uncollected stars
respawn()               // re-place all stars with an advanced deterministic seed
dispose()
_makePickup()           // internal: build one star (used by the spawn_pickups action)
```

**Notes.** Each pickup is worth `value = 100`. Distance gates
(`PICKUP_ACTIVE_RANGE_SQ`, `PICKUP_VISIBLE_RANGE_SQ`) skip animation/collection or
hide entirely. `game.js` consumes the `update()` return to add cash, emit
confetti, and trigger a respawn wave when `remaining() === 0`. The AI
`spawn_pickups` action reaches into `_makePickup()`/`pickups`.

---

### `src/helicopter.js`

**Purpose.** Ambient, non-interactive helicopters that orbit a horizontal circle
above the city with spinning rotors and a blinking belly nav light. No collision.

**Exports.**

```js
export class Helicopter { constructor(scene, opts = {}) }
export function createHelicopterPatrol(scene, count = 1)
```

`Helicopter` opts: `{ altitude = 80, radius = 220, speed = 22, startAngle = 0,
color }`. `createHelicopterPatrol` spawns `count` helicopters at staggered
angles/altitudes/radii and returns `{ helicopters, update(dt) }`.

**Key methods / API.**

```js
// Helicopter
update(dt)            // advance orbit angle, spin rotors, blink nav light
// patrol controller
update(dt)            // ticks every helicopter
```

**Notes.** Orbit uses `heading = PI - angle` so the body's forward vector aligns
with the circle tangent. The nav "light" is an emissive `MeshBasicMaterial` mesh
toggled every ~0.6 s, not a real `THREE.Light`. Shared geo/non-body materials via
module-level caches; only body color is per-instance. `game.js` holds the patrol
controller as `this.helicopterPatrol` and ticks it each frame. `update(dt)` is
deliberately allocation-free.

---

## Input, UI & Audio

### `src/controls.js`

**Purpose.** Keyboard and pointer-lock input manager. Tracks held keys and
one-frame "just pressed" edges, accumulates pointer-lock mouse deltas for camera
look, and exposes axis/isDown/pressed helpers plus lock request/release.

**Exports.**

```js
export class Input { constructor(domElement) }
```

**Key methods / API.**

```js
isDown(code)        // key currently held
pressed(code)       // key newly pressed this frame
axis(neg, pos)      // -1..+1 from a key pair
requestLock()       // request pointer lock on the canvas
releaseLock()       // exit pointer lock
endFrame()          // clear justPressed + mouse deltas (call once per frame, last)
```

**State.** `keys` (Set), `justPressed` (Set), `mouseDX`, `mouseDY`, `locked`.

**Notes.** `game.update()` reads `mouseDX/mouseDY` for camera look and
`axis/isDown/pressed` for movement, then calls `input.endFrame()` last.
`AgentConsole` swallows keystrokes in the capture phase while open so gameplay
keys do not leak through. Movement/arrow/space/shift keys are `preventDefault`ed
to stop page scroll.

---

### `src/ui.js`

**Purpose.** HUD and minimap renderer. Wraps the DOM HUD (status line,
speedometer, health/armor bars, cash, wanted stars, clock, prompts, timed toasts)
behind small setters, and draws the rotating canvas minimap (roads, beach,
buildings, vehicle and dino blips, centered player marker).

**Exports.**

```js
export class UI { constructor() }
```

**Key methods / API.**

```js
showHud(visible = true)
setStatus(text)                         // "On foot" / "Driving" / "Riding"
showSpeedo(visible) / setSpeed(mph, gear = "D")
setHealth(pct) / setArmor(pct)
setCash(n) / setStars(n) / setClock(text)
showPrompt(text)                        // e.g. "Press F to enter vehicle" (or null to hide)
toast(text, ms = 2400)                  // transient message
drawMinimap(player, world, vehicles, dinos = null)
```

**Notes.** Looks up HUD elements by id from `index.html` in the constructor.
`drawMinimap` derives the road grid from `CITY`, rotates the map by the player's
camera yaw, and draws dino blips via `dinos.forEachBlip(...)`. `game.js` throttles
the minimap to ~12 fps. `toast` is also the surface used by AI narration and
error messages.

---

### `src/audio.js`

**Purpose.** Procedural WebAudio sound engine. Synthesizes every sound in-browser
with no audio files: an RPM-driven engine drone (oscillators -> lowpass), a
looping 80s synthwave bassline + lead, and one-shot blip and noise-based impact
effects. All nodes hang off a master gain created lazily on `start()`.

**Exports.**

```js
export class AudioEngine { constructor() }
```

**Key methods / API.**

```js
start()                          // create context + master gain, build engine + music
setEngine(throttle, speedFrac)   // 0..1 each; ramp engine pitch/filter/gain
silenceEngine()                  // ramp engine gain to 0
impact(strength = 1)             // short noise-burst collision sound
blip()                           // short UI square-wave blip
setMusicVolume(v)
```

**Notes.** Created lazily and safely (try/catch around `AudioContext`); all
methods no-op until `start()` runs and `this.enabled` is set. `game.js` calls
`setEngine`/`silenceEngine` from the drive loop, `impact` on collisions, and
`blip` on enter/exit and pickups. `main.js` calls `silenceEngine()` on tab hide.

---

## AI Layer

> The AI layer is optional: with the bridge process off, the console shows
> "offline" and brains quietly back off. See [`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md),
> [`./NPC_BRAINS.md`](./NPC_BRAINS.md), and [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md)
> for the full JSON contracts. When changing or adding AI actions, keep
> [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) in sync.

### `src/agent_console.js`

**Purpose.** The in-game AI Game Master console: a DOM overlay (backtick to
toggle) that takes a natural-language prompt, POSTs it to the bridge with a world
context snapshot, and renders narration + per-action results with an expandable
JSON view. Polls `/health` for an online/offline pill.

**Exports.**

```js
export class AgentConsole { constructor(opts = {}) }
```

opts: `{ bridgeUrl, getContext, onActions, onResults?, onError, onOpen, onClose }`.

**Key methods / API.**

```js
mount()                       // build DOM, inject styles, attach key handler, poll health
open() / close() / toggle()
submit(promptText)            // async: POST /prompt {prompt, context}; fire onActions
setOnline(ok)                 // update the status pill
recordResults(actions, results) // annotate the latest transcript row with per-action status
dispose()
```

**Notes.** Constructed and `mount()`ed by `game.js`. On submit it calls
`getContext()` (= `game._agentContext()`), and on success calls
`onActions(actions, narration)` which the game routes into
`ActionInterpreter.apply(...)`; the game then calls back into
`recordResults(...)` so each row shows checks/crosses and an actions summary.
Prompt history persists to `localStorage` (`vice.console.history`). Keydown is
handled in the capture phase with `stopImmediatePropagation` so gameplay keys
never reach the game's `Input` while the console is open.

---

### `src/agent_actions.js`

**Purpose.** The AI Game Master action interpreter. `apply()` takes the JSON
actions returned by the bridge and mutates the live game. Handlers are defensive
by contract: `apply()` never throws and returns exactly one result per action.

**Exports.**

```js
export class ActionInterpreter { constructor(game) }
```

**Key methods / API.**

```js
apply(actions = [])   // run each action's _do_<type> handler; returns [{type, ok, error?, data?}]
_getHelpers()         // lazily build createHelpers(game) (also exposes _tickAnimators)
```

**Action handlers** (`_do_<type>`, the catalogue applied by `apply`):

| Category | Action types |
| --- | --- |
| Spawning | `spawn_pedestrians`, `spawn_vehicles`, `spawn_dinosaurs`, `spawn_pickups`, `spawn_landmark` |
| Recolor / atmosphere | `recolor_building`, `recolor_sky`, `recolor_ocean`, `recolor_player_part`, `set_fog`, `set_time` |
| Player / camera | `teleport_player`, `teleport_to_rooftop`, `set_player_scale`, `set_player_speed`, `boost_jump`, `set_camera_distance` |
| Economy / state | `give_cash`, `set_wanted` |
| Effects | `confetti`, `impact` |
| World control | `delete_near`, `disable_traffic`, `enable_traffic` |
| Messaging / fallback | `toast`, `unknown_request` |
| Escape hatch | `run_code` |

Internal resolvers: `_resolveNear(near)` (-> world `Vector3`; "player" or `{x,z}`),
`_resolveObstacle(target)` ("nearest"|"all"|index), `_nearestObstacle(pos)`,
`_kindToCtor(kind)` (dino dispatch), `_teleportPlayer(x,y,z)`, and
`_applyMatColor(mesh, color)` (clones materials before recoloring so shared
singletons are never globally mutated).

**`run_code`.** The universal escape hatch: compiles `action.code` via
`new Function("game", "THREE", "helpers", ...)` and runs it with the live game,
Three.js, and the `createHelpers(game)` library in scope. It tracks
`scene.children.length` before/after to warn when code ran but added nothing (the
classic "forgot `addToScene`"). Errors are caught and surfaced as a toast.

**Notes.** Constructed by `game.js` as `this.interpreter`. `disable_traffic`/
`enable_traffic` just flip `game._trafficFrozen`; the loop owns the freeze.
**Gotcha:** `_do_set_player_speed` writes `player._walkMult`/`_runMult`/
`_speedMult` (underscore-prefixed) and carries a `todo` noting that
`Player.update()` reads the non-underscore `walkMult`/`runMult`, so the action is
stored but not consumed until those names are reconciled.

---

### `src/agent_helpers.js`

**Purpose.** The `run_code` standard library. `createHelpers(game)` returns a
dictionary of pure builders + world queries + side-effecting mutators + a
registered per-frame animator system, so the AI never has to remember Three.js
boilerplate. Builders default shadows off and always attach a material.

**Exports.**

```js
export function createHelpers(game)   // -> helpers dictionary (see categories below)
```

**Helper categories** (representative members; ~100 total — not exhaustive):

| Category | Representative helpers |
| --- | --- |
| World queries | `nearestBuilding`, `buildingsWithin`, `nearestVehicle`, `nearestDino`, `playerPos`, `playerParts`, `cameraForward`, `inFrontOfPlayer`, `groundInFront`, `skyInFrontOfPlayer`, `groundAround` |
| Material / color | `color`, `makeMat`, `makeGlass`, `makeEmissive`, `recolor` |
| Geometry builders | `cube`, `box`, `sphere`, `cylinder`, `cone`, `dome`, `onionDome`, `pyramid`, `arch`, `pillar`, `column`, `wall`, `slab`, `floor`, `minaret`, `crescent`, `disc`, `torus`, `text3D` |
| Builder extras | `ring`, `plane`, `capsule`, `tree`, `house`, `groupOf` |
| Placement / composition | `place`, `placeNearPlayer`, `placeFacing`, `addToScene`, `removeFromScene`, `scale` |
| Effects | `confetti`, `impact`, `toast`, `cash` |
| Mutation helpers | `setSky`, `setOcean`, `setFog`, `freezeTraffic`, `teleport`, `setPlayerScale`, `setHour` |
| Bulk iterators | `eachBuilding`, `eachVehicle`, `eachPedestrian`, `eachDino` |
| Animation & behavior | `animate`, `cancel`, `cancelAll`, `activeAnimators`, `spin`, `bob`, `wander`, `orbit`, `follow`, `chase`, `lookAt`, `float`, `gravity`, `_tickAnimators` |
| Discovery & tagging | `tag`, `untag`, `findByTag`, `allTagged`, `clearTag`, `tags`, `lastSpawned`, `recentlyAdded`, `findByName`, `eachInScene` |
| Constants / micro-utils | `WORLD_HALF`, `PI`, `TAU`, `random`, `randInt`, `pick`, `clamp`, `lerp`, `degrees`, `radians`, `vec3`, `vec2`, `randomColor` |
| NPC brains | `makeIntelligent(obj, info)`, `unmakeIntelligent(obj)` |
| Escape hatches | `THREE`, `scene`, `game` |

**Notes.** Animators registered via `animate(fn, {ttl, name})` are driven by
`_tickAnimators(dt)`, which `game.js` calls each frame via the interpreter; the
registry is capped at `MAX_ANIMATORS = 200` and convenience animators auto-cancel
when their object leaves the scene. `addToScene` records additions so
`lastSpawned()`/`recentlyAdded(n)` work across prompts. `makeIntelligent` forwards
to `game.brainSystem.addBrain`. See [`./EXTENDING.md`](./EXTENDING.md) for adding
new helpers.

---

### `src/npc_brains.js`

**Purpose.** The intelligent-NPC engine. Each registered NPC gets its own
persistent Cursor Agent CLI session (resumed each tick via the bridge `/brain`
endpoint) that picks an intent every ~22 s; between ticks the chosen intent runs
procedurally in an allocation-free per-frame loop. The registry is hard-capped
with strict FIFO eviction.

**Exports.**

```js
export class BrainSystem { constructor(opts = {}) }
```

opts: `{ scene, camera, player, bridgeUrl, hud, budget?, getWorld? }` where
`budget` = `{ tickInterval, maxBrains, maxConcurrent, bubbleTTL, perCallTimeout }`.

**Key methods / API.**

```js
addBrain(obj, info = {})   // register an Object3D; ALWAYS succeeds (FIFO-evicts oldest at cap)
removeBrain(idOrObj)       // detach a brain (does not remove obj from scene)
count() / capacityRemaining() / isFull()
update(dt)                 // execute intents, schedule /brain calls, project speech bubbles
dispose()
```

`addBrain` info: `{ name?, personality?, kind?, intent?, speed?, owned? }`;
returns the brain id (also stored on `obj.userData.brainId`, with the brain record
on `obj.userData.brainOverride`).

**Intents.** `idle`, `wander`, `walk_to`, `follow_player`, `flee_player`,
`dance`, `observe`, `chase_target`, `sit`, `jump` (`VALID_INTENTS`). Moods:
`happy`, `angry`, `curious`, `afraid`, `bored`, `excited`, `mischievous`
(`VALID_MOODS`, mapped to speech-bubble border colors).

**Notes.** Constructed by `game.js` and ticked each frame; `_enrollInitialIntelligentNPCs`
promotes a few pedestrians (which then set `userData.brainOverride` so
`PedestrianCrowd` stops wandering them). Per-NPC `/brain` requests carry the NPC
snapshot + a small world snapshot and a `sessionId` for `--resume` continuity;
failures apply an exponential backoff. Speech bubbles are pooled DOM nodes
projected to screen space allocation-free using pre-allocated scratch vectors.
NPCs not created `owned` keep their scene membership when evicted.

---

### `server/bridge.mjs`

**Purpose.** The local Node HTTP bridge between the browser and the Cursor
`agent` CLI. Run with `node server/bridge.mjs` (or `npm run bridge`); no external
dependencies. Default port `5174` (override with `--port` or `PORT`).

**Endpoints.** `POST /prompt` (Game Master: prompt + context -> `{narration,
actions}`), `POST /brain` (one NPC per call -> `{intent, sessionId}`), and
`GET /health`. System prompts are loaded from sections of
[`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) (with compiled-in fallbacks), and
the CLI's JSON envelope is unwrapped/parsed defensively. See
[`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md) for the full bridge walkthrough.

---

## Dinosaurs

All dino modules follow the project performance contract: module-level shared
geometries/materials per species (lazy-built once), `MeshLambertMaterial`
everywhere, no shadows, allocation-free `update()`, and distance gates that skip
animation past `ANIM_DIST` and hide past `VISIBLE_DIST`. Ground dinos use
+Z-forward (`fwd = (sin h, 0, cos h)`); fliers use `-Z`-forward orbit math.

### `src/dinos/herd.js`

**Purpose.** The herd manager. Spawns a weighted mix of ground and flying dinos
across the playable map (avoiding the ocean and the player's spawn), delegating
model construction to the other dino modules. Ticks every dino each frame and
provides minimap blips plus squash-on-run-over for the tiny Compsognathus.

**Exports.**

```js
export class DinoHerd { constructor(scene, layout, { ground = 6, flying = 3, seed = 4242, playerSpawn = null } = {}) }
```

**Key methods / API.**

```js
update(dt, playerPos)        // tick every ground + flying dino
squashNear(pos, radius = 1.5)// remove tiny Compys within radius; returns count
forEachBlip(cb)              // cb(x, z, kind, isFlying) for the minimap
count() / dispose()
```

**State.** `dinos` (ground array), `fliers` (flying array) — both read directly by
the `spawn_dinosaurs` and `delete_near` actions and by `agent_helpers.eachDino`.

**Notes.** `GROUND_WEIGHTS`/`FLYING_WEIGHTS` bias toward small/common species
(T-Rex and Quetzalcoatlus are rare). `game.js` constructs it with the player's
spawn and the quality preset's `dinosGround`/`dinosFlying`, then ticks
`update` and calls `squashNear` while driving.

---

### `src/dinos/ground_large.js`

**Purpose.** The big ground species as articulated `THREE.Group` rigs with walk,
tail, neck, jaw, and body-bob motion, each wandering the map via waypoints.

**Exports.**

```js
export const KINDS                       // ["trex", "brachiosaurus", "triceratops"]
export class LargeDino { constructor(scene, kind, opts = {}) }
export function createDino(scene, kind, opts = {})
```

opts: `{ x, z, heading, scale, wanderRadius }`.

**Key methods / API.**

```js
setTarget(x, z)
update(dt, playerPos = null)   // integrate toward waypoint, distance-gate animation
dispose()
```

**Notes.** Shadows off on every mesh; per-species shared resources via
`getShared(kind)`. Beyond `VISIBLE_DIST` the rig still drifts in coarse 2-second
steps so it is not frozen when the player returns. `dispose()` never frees the
shared geo/mat (reused by siblings).

---

### `src/dinos/ground_misc.js`

**Purpose.** The medium and small ground species, each a `THREE.Group` rig with a
species-specific gait and silhouette (plates, club, sickle claw, crest, ...).

**Exports.**

```js
export const KINDS  // ["stegosaurus","ankylosaurus","raptor","parasaurolophus","compsognathus"]
export class MiscDino { constructor(scene, kind, opts = {}) }
export function createDino(scene, kind, opts = {})
```

opts: `{ x, z, heading, scale, wanderRadius }`.

**Key methods / API.**

```js
setTarget(x, z)
update(dt, playerPos = null)   // wander + distance-gated per-species animation
dispose()
```

**Notes.** A `SPECIES` table maps each kind to `{ walkSpeed, turnLambda, animFreq,
build, animate }`; `build()` returns `{ group, anim }` and the per-species
`animate(d)` reads `d._anim`/`d._phase`. Shared `MeshLambertMaterial`s are cached
by `(color, emissive)` in `_matCache`; geometries are per-species lazy pools.
Compsognathus is the species `DinoHerd.squashNear` targets.

---

### `src/dinos/flying.js`

**Purpose.** Flying pterosaurs that orbit lazy circles above the city with
per-species wing-flap envelopes and gentle orbit-center drift so they do not trace
identical laps.

**Exports.**

```js
export const KINDS  // ["pteranodon", "quetzalcoatlus", "microraptor"]
export class FlyingDino { constructor(scene, kind, opts = {}) }
export function createFlyingDino(scene, kind, opts = {})
```

opts: `{ centerX, centerZ, altitude, radius, speed, startAngle, scale }`.

**Key methods / API.**

```js
update(dt, playerPos = null)   // advance orbit, drift center, bob, bank, flap wings
dispose()                      // remove group only (shared geo/mat are singletons)
```

**Notes.** Orbit math matches the helicopter (`heading = PI - angle`); past 400 m
the flier freezes its pose. Per-species flap parameters (`_flapHz`, `_flapAmp`,
glide envelope) give Microraptor a frantic beat and Quetzalcoatlus a long glide.
Built/ticked by `DinoHerd`; also spawnable via the `spawn_dinosaurs` action.

---

## Utilities

### `src/utils.js`

**Purpose.** Shared math and helper primitives used across the codebase.

**Exports.**

```js
export const TAU                                   // Math.PI * 2
export function rand(min, max)                     // uniform float
export function randInt(min, max)                  // inclusive int
export function pick(arr)                           // random element
export function clamp(v, lo, hi)
export function lerp(a, b, t)
export function dampAngle(current, target, lambda, dt)  // shortest-arc exp smoothing
export function damp(current, target, lambda, dt)       // frame-rate-independent exp smoothing
export function makeRng(seed = 1337)               // seedable mulberry32 -> () => float
export const v3 = (x, y, z) => THREE.Vector3
export const v2 = (x, y) => THREE.Vector2
export function disposeObject(obj)                  // recursive geometry/material dispose
export function aabbCollide(ax, az, ahw, ahd, bx, bz, bhw, bhd)
export function resolveCircleAabb(px, pz, radius, bx, bz, bhw, bhd) // -> {x,z,nx,nz,overlap} | null
export function smoothstep(edge0, edge1, x)
```

**Notes.** `makeRng` powers deterministic procedural generation (`world.js`,
`pickups.js`, `dinos/herd.js`). `damp`/`dampAngle` are the standard smoothing
primitives for camera, steering, headings, and NPC turning. `resolveCircleAabb`
is the single collision routine used by player, vehicle, and motorcycle building
collisions. (`agent_helpers.js` and `npc_brains.js` reimplement a few of these
locally so sandboxed code / the brain hot loop need no imports.)

---

## Conventions

- **Plain ES modules, no build step.** Every file is a native ES module loaded by
  the browser; there is no bundler or transpiler. `index.html` declares an
  importmap pinning `three` to **r160** (`three@0.160.0`) from a CDN.
- **Relative imports.** Modules import each other by relative path with the `.js`
  extension (e.g. `import { CITY } from "./world.js"`); dino modules import the
  city as `../world.js`. Three.js is imported bare as `import * as THREE from
  "three"` (resolved by the importmap).
- **Shared geometry/material singletons.** Entity modules (vehicles, bikes,
  helicopters, pedestrians, dinos, landmarks, world props) lazily build one pool
  of geometries and materials per type/species and reuse it across all instances
  to keep draw calls, GPU memory, and program switches low. Body/accent colors
  are the only per-instance materials, keyed in a `Map`. Recoloring a shared
  material affects every instance — clone first if that is not intended (the AI
  interpreter/helpers always clone before recoloring).
- **Allocation-free hot paths.** Per-frame `update()` methods avoid `new`: they
  use pre-allocated scratch vectors, mutate existing transforms/plain objects,
  and compare squared distances to avoid `sqrt`. Particle emitters and the brain
  bubble projector recycle pooled slots.
- **Distance culling.** Entities gate animation past an `ANIM_DIST` and hide
  (`group.visible = false`) past a `VISIBLE_DIST`, using squared thresholds; some
  keep drifting in coarse steps while culled so they are not frozen on return.
- **ASCII-only source.** Source and docs stay ASCII; UI glyphs (stars, bullets)
  are written as escape sequences in the DOM code.
- **Keep the AI protocol in sync.** When you add or change an AI action (in
  `agent_actions.js`) or a `run_code` helper (in `agent_helpers.js`), update
  [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) (the bridge loads its system
  prompts from that file) and the AI docs
  ([`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md),
  [`./NPC_BRAINS.md`](./NPC_BRAINS.md)).

---

_See also: [`./ARCHITECTURE.md`](./ARCHITECTURE.md) ·
[`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md) ·
[`./NPC_BRAINS.md`](./NPC_BRAINS.md) · [`./EXTENDING.md`](./EXTENDING.md) ·
[`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) · [`../README.md`](../README.md)_
