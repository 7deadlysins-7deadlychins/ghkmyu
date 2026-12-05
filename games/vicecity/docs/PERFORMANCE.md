# VICE — Performance Guide

VICE is designed to run a whole neon open world — city, traffic, crowds,
dinosaurs, particles, and AI NPCs — on an ordinary laptop with an integrated
GPU. This guide documents every performance lever: the three quality presets,
the adaptive render-scale loop, the frame-time clamp, the entity-level
techniques, and the AI brain budget. It closes with practical tips for players
and contributors.

See also [`./WORLD_AND_RENDERING.md`](./WORLD_AND_RENDERING.md) for how the world
is built and [`./ARCHITECTURE.md`](./ARCHITECTURE.md) for the full system tour.

---

## 1. Quality presets

The `Game` constructor (`src/game.js`) picks a budget from a `PRESETS` table,
keyed by `low` / `med` / `high` (chosen on the start screen; defaults to `low`).
Every number below is verbatim from `src/game.js`:

| Setting | LOW | MED | HIGH |
| --- | --- | --- | --- |
| `pixelRatio` | `0.75` | `1.0` | `1.0` |
| `renderScale` | `0.85` | `1.0` | `1.0` |
| `shadows` | `false` | `true` | `true` |
| `antialias` | `false` | `false` | `true` |
| `pedestrians` | `10` | `16` | `22` |
| `traffic` | `4` | `6` | `8` |
| `pickups` | `8` | `12` | `14` |
| `helicopters` | `1` | `1` | `1` |
| `particlesMax` | `140` | `220` | `280` |
| `dinosGround` | `6` | `12` | `20` |
| `dinosFlying` | `3` | `5` | `8` |
| `maxIntelligent` | `4` | `4` | `4` |
| `initialIntelligent` | `2` | `3` | `4` |

A few things worth calling out:

- **`pixelRatio` vs `renderScale` are independent multipliers.** `pixelRatio`
  feeds `renderer.setPixelRatio(Math.min(Q.pixelRatio, window.devicePixelRatio))`;
  `renderScale` sizes the drawing buffer in `onResize()`
  (`innerWidth * renderScale`). On LOW you render at `0.75` DPR *and* `0.85`
  internal scale, then CSS upscales to fill the window — a big fill-rate win on
  integrated GPUs.
- **Shadows are off entirely on LOW.** The shadow pass is one of the most
  expensive things on weak GPUs, so LOW skips it; the scene still looks right
  because so few objects cast shadows anyway (see section 4).
- **`maxIntelligent` is `4` in every preset.** Only the *initial* enrollment of
  intelligent pedestrians varies (2 / 3 / 4). The hard cap on concurrent AI
  brains never changes — that bounds concurrent agent processes regardless of
  graphics setting (see section 5).
- **Entity counts** (pedestrians, traffic, pickups, dinos, particles) all scale
  with the preset and are passed straight into the subsystem constructors.

### How the budgets are applied

```js
this.particles  = new ParticleSystem(this.scene, { maxParticles: this._q.particlesMax });
this.pedestrians = new PedestrianCrowd(this.scene, this.world.layout, this._q.pedestrians);
this.pickups    = new PickupSystem(this.scene, this.world.layout, { count: this._q.pickups });
this.dinos      = new DinoHerd(this.scene, this.world.layout, {
  ground: this._q.dinosGround, flying: this._q.dinosFlying, /* ... */ });
```

Parked vehicles are derived from `traffic`:
`maxParked = Math.max(3, Math.round(traffic * 1.2))`, and ambient traffic samples
`traffic` lanes from all available road lanes.

---

## 2. Adaptive render-scale

On top of the static preset, VICE continuously adapts the **render scale** to the
measured frame rate, so a momentarily heavy scene degrades resolution instead of
stuttering, and recovers when things calm down.

FPS is measured in the main loop (`Game._tick`) over a rolling ~1.5 s window:

```js
this._fpsAccum  = (this._fpsAccum || 0) + raw;   // raw, unclamped dt
this._fpsFrames = (this._fpsFrames || 0) + 1;
if (this._fpsAccum >= 1.5) {
  const fps = this._fpsFrames / this._fpsAccum;
  this._fpsAccum = 0; this._fpsFrames = 0;
  this._maybeAdaptQuality(fps);
}
```

`_maybeAdaptQuality(fps)` is the whole policy:

```js
_maybeAdaptQuality(fps) {
  if (fps < 30 && this.renderScale > 0.55) {
    this.renderScale = Math.max(0.55, this.renderScale - 0.1);   // drop a notch
    this.onResize();
  } else if (fps > 55 && this.renderScale < 1.0) {
    this.renderScale = Math.min(1.0, this.renderScale + 0.05);   // recover slowly
    this.onResize();
  }
}
```

In words:

- **Below ~30 FPS**, drop `renderScale` by `0.1`, down to a floor of `0.55`.
- **Above ~55 FPS**, nudge `renderScale` back up by `0.05`, up to a ceiling of
  `1.0`.
- It recovers in smaller steps (`+0.05`) than it cuts (`-0.1`), so it settles
  rather than oscillating.

`onResize()` re-sizes only the WebGL backing buffer
(`Math.floor(innerWidth * renderScale)`), while CSS keeps the canvas at full
window size, so the page never reflows — the image just gets sharper or softer.

---

## 3. dt clamping in the frame loop

Each frame reads the clock delta and **hard-clamps it to 50 ms** before stepping
any simulation:

```js
_tick = () => {
  const raw = this.clock.getDelta();
  const dt = Math.min(0.05, raw);   // never integrate more than 50 ms at once
  this.update(dt);
  this.render();
  // ... raw (not dt) is what feeds FPS measurement ...
};
```

Why this matters: if a single frame hitches (GC pause, tab refocus, a heavy AI
action), `raw` can spike to hundreds of milliseconds. Integrating physics,
movement, and animation that far in one step would teleport entities, blow
through collisions, and produce an *even heavier* next frame — a death spiral.
Clamping `dt` to `0.05` caps how far anything advances per frame, so the worst a
hitch does is briefly slow time, never explode it. Note the loop deliberately
uses the **unclamped `raw`** for FPS accounting so the adaptive logic sees the
true frame time.

---

## 4. Entity-level techniques

Every entity family follows the same disciplines. None of these are optional —
they are what make 30+ cars, 20 pedestrians, 20+ dinosaurs, and thousands of
particles coexist.

### 4.1 Shared geo/mat singletons

One geometry and one material reused across all instances, behind a lazy
`getShared()` accessor, with per-color materials memoised in a `Map`. This
collapses N-instances-worth of GPU state down to a constant. See the diagram and
full list in
[`./WORLD_AND_RENDERING.md`](./WORLD_AND_RENDERING.md#6-the-shared-singleton-geometrymaterial-pattern).
Examples: `vehicle.js`/`motorcycle.js` `getShared()` + `getBodyMat(color)`,
`pedestrians.js` `materialsByColor`, the per-species buckets in `dinos/*.js`, and
`landmarks.js` `_matCache`.

### 4.2 Distance culling (squared-distance gates)

Subsystems receive the player position each frame and gate work by **squared**
distance (no `sqrt` in the hot loop):

| System | Animate within | Visible within | Recycle / freeze |
| --- | --- | --- | --- |
| Pedestrians (`pedestrians.js`) | `ANIM_DIST = 80` m | `VISIBLE_DIST = 180` m | `RECYCLE_DIST = 220` m -> respawn near player (55-120 m band) |
| Ground dinos (`dinos/ground_large.js`, `ground_misc.js`) | `ANIM_DIST = 120` m | `VISIBLE_DIST = 200` m | beyond visible: coarse 2 s drift, pose frozen |
| Flying dinos (`dinos/flying.js`) | (always animates when near) | freeze beyond `400` m (`160000 = 400^2`) | n/a (orbiters) |

Beyond the animation gate, an entity stops updating its joints/limbs (renders in
a neutral pose); beyond the visibility gate, its `group.visible` is set to
`false` so it costs nothing in the render pass but still exists for recycling.

### 4.3 Visibility / recycling

Pedestrians never grow unbounded: `PedestrianCrowd` toggles `group.visible` by
distance, and once a ped passes `RECYCLE_DIST` it is teleported to a fresh
sidewalk in a `[55, 120]` m band around the player (`_placeOnRandomSidewalk`),
so the crowd is always "near the action" without ever allocating new meshes.

### 4.4 No shadows on traffic (and most things)

Shadow casting is reserved for a tiny set of objects. `TrafficCar` explicitly
disables it on its chassis:

```js
if (this._chassisMesh) {
  this._chassisMesh.castShadow = false;     // the bulk of the savings
  this._chassisMesh.receiveShadow = false;  // on a 30+ car scene
}
```

Pedestrians drop shadows on every mesh wholesale; dinosaurs' `makeMesh`/
`noShadows` force shadows off; landmarks run a `_stripShadows` traversal after
building; helper-built objects default shadows off via `killShadows`. Only
buildings (cast), the ground/roads/sidewalks/beach (receive), the player's car
chassis (cast), and a motorcycle's frame (cast) participate.

### 4.5 Particle pools (allocation-free)

`src/particles.js` is a pooled, allocation-free system. There is one `_Emitter`
per effect — `smoke`, `impact`, `exhaust`, `fireflies`, `confetti` — each a
single `THREE.Points` cloud on a shared point-sprite `ShaderMaterial`, backed by
pre-sized `Float32Array` ring buffers. Spawning recycles a dead slot
(`_findDeadSlot`) rather than allocating; the hot path only writes into typed
arrays and flips `needsUpdate`.

Per-effect budgets scale from `particlesMax`:

```js
const base = { smoke: 120, impact: 120, exhaust: 80, fireflies: 80, confetti: 120 };
const scale = maxParticles / 600;        // 600 is the un-passed default
const budget = { /* each: */ Math.max(8, Math.round(base[k] * scale)) };
```

So on LOW (`particlesMax = 140`, `scale ~= 0.23`) the smoke/impact/confetti pools
are ~28 each and exhaust/fireflies ~19 each; on HIGH (`280`) they roughly double.
The `max(8, ...)` floor guarantees an effect never collapses to nothing.

### 4.6 Capped counts

Several systems clamp regardless of what a caller (or the AI) requests:
`PedestrianCrowd` hard-caps at `MAX_PEDS = 20`; parked vehicles cap at
`Math.max(3, round(traffic * 1.2))`; the AI action interpreter clamps spawns
(pedestrians <= 30, vehicles <= 8, dinos <= 8); and the brain registry caps at
`maxBrains` (section 5).

---

## 5. The AI / NPC budget

Intelligent NPCs are the most expensive feature, because each one drives its own
**persistent Cursor Agent CLI session** through the local bridge. To keep
concurrent `agent` subprocesses from overwhelming a developer laptop, the brain
system is hard-bounded.

The `Game` constructor wires the budget:

```js
this.brainSystem = new BrainSystem({
  /* ... */
  budget: {
    tickInterval: 22,                  // seconds between decisions per NPC
    maxBrains: this._q.maxIntelligent, // 4 in every preset
    maxConcurrent: this._q.maxIntelligent,
    bubbleTTL: 5,
    perCallTimeout: 60_000,            // ms per /brain request
  },
});
```

Key bounds (`src/npc_brains.js`):

- **FIFO cap of 4.** The registry is an insertion-ordered `Map`; `addBrain`
  **always succeeds**, evicting the oldest brain when at `maxBrains`. This is the
  single most important AI guardrail — there are never more than 4 concurrent NPC
  brains, so there are never more than 4 long-lived agent sessions.
- **Concurrency cap.** `_maybeSchedule` refuses to fire a `/brain` call while
  `_inFlight >= maxConcurrent`, and applies a per-brain `failureBackoff`
  (`+10 s` per failure, capped at `60 s`) so a flaky bridge does not hammer the
  CLI. Each request has its own `AbortController` and a `perCallTimeout`.
- **Cheap between ticks.** A brain only talks to the LLM about every 22 s; in
  between, the chosen intent (`idle`, `wander`, `walk_to`, `follow_player`,
  `flee_player`, `dance`, `observe`, `chase_target`, `sit`, `jump`) is executed
  in an allocation-free `_executeIntent` hot path.
- **Owned vs borrowed eviction.** Evicting an `owned: true` brain (a creature
  spawned via `run_code`) removes it from the scene; evicting a borrowed game
  pedestrian just drops the brain and lets it return to procedural wandering.

For the full brain protocol and intent vocabulary, see
[`./NPC_BRAINS.md`](./NPC_BRAINS.md).

---

## 6. Practical tips

### For players

- **Start on LOW.** The start screen defaults to LOW for a reason; it disables
  shadows and antialiasing and renders at a lower internal resolution. The hint
  on screen says it plainly: "Stay on LOW if your laptop slows down." You can
  always try MED/HIGH and drop back.
- **Plug in your laptop.** On battery, most laptops throttle the GPU/CPU. Mains
  power often doubles sustained frame rates.
- **Close other tabs.** A browser game shares the GPU and memory with every
  other tab. Heavy sites (video, other WebGL, lots of DOM) steal frames.
- **Let it settle.** The adaptive render-scale takes a second or two to find a
  stable resolution after a heavy moment (a big AI spawn, lots of traffic). If it
  looks soft after chaos, it will sharpen back up once the frame rate recovers.
- **Heat note.** Sustained 3D rendering will warm up a laptop and spin its fans;
  that is normal. If thermals push the machine to throttle, drop to LOW and/or
  ensure good airflow — a hot, throttled CPU/GPU is the most common cause of a
  game that "got slower after a while."

### For contributors

- **Profile before optimizing.** Use the browser's Performance panel and the
  WebGL frame stats. Watch draw calls and program switches — the shared-singleton
  pattern exists to keep both low; a regression usually shows up as a jump in
  distinct materials/programs.
- **No per-frame allocations in hot paths.** `update(dt)` methods must not `new`
  anything. Reuse pre-allocated scratch (`this._tmp`, `this._scratchV`), mutate
  vectors in place, and prefer scalar math. Allocating in a loop that runs every
  frame creates GC pressure that shows up as periodic stutter.
- **Reuse temporaries.** Follow the existing convention: one `THREE.Vector3`
  scratch per class, reused. Particle emitters reuse a single `_tmpColor`.
- **Compare squared distances.** Keep `sqrt` out of distance gates; compare
  `dx*dx + dz*dz` against a squared threshold, exactly like
  `PedestrianCrowd.update` and the dino update paths.
- **Respect the disciplines for any new entity.** Share geo/mat via a
  `getShared()` singleton, gate animation/visibility by distance, keep shadows
  off unless it truly needs them, and cap counts. See the recipes in
  [`./EXTENDING.md`](./EXTENDING.md).
- **Keep it running on LOW.** The bar for any change is that it still holds frame
  rate on the LOW preset on an integrated GPU. If a feature only works on HIGH,
  gate it behind the preset.

---

## See also

- [`./WORLD_AND_RENDERING.md`](./WORLD_AND_RENDERING.md) — world build, shaders,
  renderer setup, the shared-singleton pattern.
- [`./EXTENDING.md`](./EXTENDING.md) — add entities the performant way.
- [`./NPC_BRAINS.md`](./NPC_BRAINS.md) — the intelligent-NPC brain system.
- [`./ARCHITECTURE.md`](./ARCHITECTURE.md) — the full system tour.
