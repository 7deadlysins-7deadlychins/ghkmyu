# VICE — Extending & Modding Guide

VICE has no build step and no binary assets, which makes it unusually pleasant to
hack on: edit a file, refresh the tab, see the change. This guide gives concrete,
copy-pasteable recipes for the most common extensions — a new vehicle, a new
dinosaur, a new landmark, a new AI action, a new `run_code` helper, and making an
entity intelligent — plus the conventions every change must follow.

Before adding an entity, skim
[`./PERFORMANCE.md`](./PERFORMANCE.md) and the shared-singleton section of
[`./WORLD_AND_RENDERING.md`](./WORLD_AND_RENDERING.md#6-the-shared-singleton-geometrymaterial-pattern):
the whole codebase leans on shared geometry/materials, distance culling, and
shadows-off, and your addition should too.

---

## 0. The dev loop (no build step)

The static game is just files served over HTTP. There is nothing to compile.

```bash
# Serve the project root on http://localhost:5173
npm start        # alias: npm run dev  (both run: npx --yes serve@14 -l 5173 .)
```

Then open `http://localhost:5173`, click a quality button, and press
**DRIVE INTO THE SUNSET**. To iterate: **edit any file in `src/` and refresh the
tab.** That's the entire loop. Because `index.html` uses an ES-module importmap
(Three.js r160 from a CDN), the browser loads your `src/*.js` directly — no
bundler, no watch process.

### Running the AI bridge (for AI Game Master + NPC brains)

The AI features need the local bridge, which shells out to the Cursor `agent`
CLI. Run it in a second terminal:

```bash
# Starts the bridge on http://localhost:5174 (POST /prompt, POST /brain, GET /health)
npm run bridge   # runs: node server/bridge.mjs
```

With the bridge up, press backtick (`` ` ``) in-game to open the AI Game Master
console. The brain system also polls the bridge for intelligent NPCs. With the
bridge **off**, the console shows "offline" and brains simply stay quiet — the
static game is fully playable without it. The bridge is zero-dependency Node
(>=18) and reads its system prompts straight out of `AGENT_PROTOCOL.md` at boot.

---

## 1. Recipe: add a new vehicle

**Model after** `src/vehicle.js` (cars + ambient `TrafficCar`) and
`src/motorcycle.js` (a two-wheeler that mirrors the same public API).

### The shared Vehicle API

Anything drivable must expose the surface `game.js` and the AI rely on. From
`motorcycle.js`'s own docs, that is: the constructor signature
`new Thing(scene, opts)`, the methods `update(dt, input, obstacles)`, `enter`,
`exit`, `distanceTo`, `getExitPosition`, `resetUpright`, `setHeadlights`, plus
the fields `.group`, `.position`, `.velocity`, `.heading`, `.speed`, `.steer`,
`.wheels`, `.driver`, `.kind`, and `.maxFwdSpeed`. `update`'s `input` is
`{ throttle, steer, brake, handbrake, boost }`. The `wheels` array entries are
`{ mesh, spin, front, side, x, z }` so the tire-smoke code in `game.js`
(`v.wheels?.filter((w) => !w.front)`, `w.mesh.getWorldPosition(...)`) keeps
working unchanged.

### Steps

1. **Build geometry once, share it.** Add a lazy `getShared()` singleton (copy
   the shape of `vehicle.js`'s) holding all geometries and the cheap materials,
   plus a `bodyMats` `Map` for per-color paint:

```js
let _shared = null;
function getShared() {
  if (_shared) return _shared;
  _shared = {
    chassisGeo: new THREE.BoxGeometry(/* ... */),
    // ...cheap MeshLambertMaterial trim/glass/wheel/rim...
    bodyMats: new Map(),   // color -> shared MeshStandardMaterial
  };
  return _shared;
}
function getBodyMat(color) {
  const s = getShared();
  let m = s.bodyMats.get(color);
  if (!m) { m = new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.35 }); s.bodyMats.set(color, m); }
  return m;
}
```

2. **Keep shadows minimal.** Let at most one mesh cast a shadow (the car's
   chassis, the bike's frame). Anything used as ambient traffic should disable
   shadows entirely (see `TrafficCar`).

3. **Register a color if needed.** Body paint comes from `CAR_COLORS` (exported
   from `vehicle.js`). Add a hex there if your vehicle wants a new hue.

4. **Wire it into spawning.** Two paths:
   - **Parked / drivable.** `Game.spawnVehicles()` (in `game.js`) picks a
     constructor: `const Ctor = isBike ? Motorcycle : Vehicle;`. Add your class to
     that choice (e.g. a rarer roll for a new kind), and it becomes enterable via
     **F** with no other changes, because it speaks the shared API.
   - **Ambient traffic.** Subclass with an `updateAI(dt, obstacles)` like
     `TrafficCar` and push instances in `Game.spawnTraffic()`. The loop already
     calls `t.updateAI(dt, ...)` for everything in `game.traffic` (and skips it
     when `game._trafficFrozen`).

5. **Let the AI spawn it.** `_do_spawn_vehicles` in `agent_actions.js` maps
   `kind === "motorcycle" ? Motorcycle : Vehicle`. Extend that mapping and add
   your `kind` to the `spawn_vehicles` row in `AGENT_PROTOCOL.md` section 3.

---

## 2. Recipe: add a new dinosaur species

**Model after** the `src/dinos/` modules. Species are split across three files by
body plan, each exporting `KINDS` and `createDino(scene, kind, opts)`:

| File | Species (`KINDS`) | Class |
| --- | --- | --- |
| `ground_large.js` | `trex`, `brachiosaurus`, `triceratops` | `LargeDino` |
| `ground_misc.js` | `stegosaurus`, `ankylosaurus`, `raptor`, `parasaurolophus`, `compsognathus` | `MiscDino` |
| `flying.js` | `pteranodon`, `quetzalcoatlus`, `microraptor` | `FlyingDino` |

### Steps (a small/medium ground dino — `ground_misc.js`)

1. **Add the id to `KINDS`** at the top of the file.
2. **Add per-species shared geometry** behind a lazy getter (the file uses a
   `_geos` cache and a `mat(color, emissive?, ei?)` `_matCache`). Never `new` a
   material per instance; never cast/receive shadows (`noShadows(mesh)`).
3. **Write a `buildXxx()`** that returns `{ group, anim }`, where `anim` holds the
   sub-groups you animate (legs, tail, head), and an **`animateXxx(d)`** that
   poses them from `d._phase`.
4. **Register it in the `SPECIES` table** with tuning:

```js
const SPECIES = {
  // ...
  myraptor: { walkSpeed: 4.0, turnLambda: 3.5, animFreq: 2.2,
              build: buildMyRaptor, animate: animateMyRaptor },
};
```

   `MiscDino` already handles wandering, the distance gates
   (`ANIM_DIST = 120`, `VISIBLE_DIST = 200`), and the allocation-free hot path —
   you only supply geometry + a pose function.

### Spawn weighting (`herd.js`)

`DinoHerd` (`src/dinos/herd.js`) routes by checking which file owns a kind
(`isLargeKind` / `isMiscKind`) and spawns a weighted mix. Add your species to the
weight table — heavier weight = more common:

```js
const GROUND_WEIGHTS = [
  ["compsognathus", 7], ["raptor", 5], ["parasaurolophus", 3],
  ["stegosaurus", 3],   ["triceratops", 3], ["ankylosaurus", 2],
  ["brachiosaurus", 2], ["trex", 1],
  ["myraptor", 4],      // <- new species, fairly common
];
```

(Flyers have their own `FLYING_WEIGHTS`.) Because the herd dispatches by `KINDS`
membership, once your id is in the right `KINDS` array and the weight table, it
spawns automatically at world build.

### Minimap blip (free)

You do **not** need to touch the minimap. `DinoHerd.forEachBlip(cb)` enumerates
every entry in `this.dinos` and `this.fliers`, and `UI.drawMinimap` already draws
a blip per callback (green for ground, lime for flying). A new species in those
lists shows up on the minimap with no extra code.

### AI spawns (free)

`agent_actions.js` builds `ALL_GROUND_KINDS = [...LARGE_KINDS, ...MISC_KINDS]` and
routes `_do_spawn_dinosaurs` through `_kindToCtor(kind)`, which checks each file's
`KINDS`. Your new id is therefore spawnable by the AI immediately — though it is
good manners to mention representative kinds in the `spawn_dinosaurs` row of
`AGENT_PROTOCOL.md` section 3.

---

## 3. Recipe: add a new procedural landmark

**Model after** `src/landmarks.js`. Landmarks are built from primitives only
(`Box`/`Cylinder`/`Cone`/`Sphere`/`Lathe`), reuse a `_matCache` and a per-kind
geometry bucket, and have all shadows stripped after build.

### Steps

1. **Add the name to `KINDS`** (the exported catalogue array).
2. **Write a `_buildXxx(opts)`** that returns a `THREE.Group`. Pull geometry from
   the per-kind bucket so repeated spawns are cheap:

```js
function _buildMyTower(opts) {
  const s = _getShared("my_tower");          // per-kind geometry bucket
  if (!s.baseGeo) {                          // lazily build geometry ONCE
    s.baseGeo  = new THREE.BoxGeometry(10, 4, 10);
    s.shaftGeo = new THREE.CylinderGeometry(2, 2.4, 40, 12);
    s.capGeo   = _lathePoints([[0,0],[3,0],[2,2],[0,4]], 16); // onion/dome trick
  }
  const stone = _makeMat(opts.colorAccent ?? 0xc8a566);  // cached Lambert
  const g = new THREE.Group();
  const base = new THREE.Mesh(s.baseGeo, stone);  base.position.y = 2;  g.add(base);
  const shaft = new THREE.Mesh(s.shaftGeo, stone); shaft.position.y = 24; g.add(shaft);
  const cap = new THREE.Mesh(s.capGeo, stone);     cap.position.y = 44;  g.add(cap);
  return g;
}
```

3. **Register it in `_BUILDERS`** (the dispatch table mapping kind -> builder).
4. **Teach `resolveKind` to recognise it** if you want fuzzy/alias matching
   (e.g. nicknames). `resolveKind` already does substring matching against
   `KINDS`, so `"my_tower"` resolves out of the box; add to the `aliases` map for
   extras like `"mytower"` or `"spire"`.

`spawnLandmark(scene, kind, opts)` then works unchanged: it resolves the kind,
calls your builder, positions/scales the group, runs `_stripShadows`, and adds it
to the scene. The AI's `_do_spawn_landmark` calls the same path, so
`{ "type": "spawn_landmark", "kind": "my_tower" }` works immediately.

### The lathe / onion-dome trick

Bulbous, rounded silhouettes (onion domes, minaret caps, the lighthouse roof) are
made with `LatheGeometry` — you give a 2D profile of `[x, y]` points (x = radius
from the axis, y = height) and Three.js **revolves it around the Y axis**.
`landmarks.js` wraps this in `_lathePoints(profile, segments)`:

```js
function _lathePoints(profile, segments = 16) {
  const pts = profile.map(([x, y]) => new THREE.Vector2(x, y));
  return new THREE.LatheGeometry(pts, segments);
}
// Taj Mahal onion dome: wide bulb -> pinched neck -> point
s.domeGeo = _lathePoints(
  [[0,0],[4.5,0],[7.5,2],[8.5,5],[7.5,8.5],[5,11],[2,13],[0.8,14.5],[0,15.5]], 18);
```

Tune the profile so x swells in the middle and tapers to `0` at the top for the
classic onion shape. The same helper is exposed to the AI as
`helpers.onionDome(r, color)` for `run_code` (see below).

---

## 4. Recipe: add a new AI action (Game Master)

The AI Game Master speaks a strict JSON contract. Adding an action touches three
places that **must stay in sync** — this is the golden rule of the AI layer.

### Steps

1. **Add a `_do_<type>` handler** to `ActionInterpreter` in
   `src/agent_actions.js`. The dispatcher calls `this['_do_' + action.type]`, so
   the method name *is* the action `type`. Be defensive — never throw; return a
   small result object:

```js
_do_make_rain(action) {
  const drops = clamp(Math.floor(Number(action.count ?? 40)), 1, 200);
  // ...mutate this.game.* using THREE / helpers, guarding everything...
  return { drops };                 // surfaced back to the console UI
}
```

   `apply()` already wraps each handler in try/catch and records
   `{ type, ok, error?, data? }`, so a thrown error becomes `ok: false` rather
   than a crash. Use the existing helpers (`_resolveNear`, `_resolveObstacle`,
   `_applyMatColor` which clones shared materials, etc.).

2. **Document the `type` in `AGENT_PROTOCOL.md` section 3** (the action
   catalogue table). The bridge does not read this table directly, but it is the
   human source of truth the system prompt points the model at.

3. **Add an example to the system prompt** in `AGENT_PROTOCOL.md` section 5 (the
   verbatim block). This is what the model actually sees — the bridge lifts this
   fenced block out of the file at boot (`loadSystemPrompt`). If the model never
   sees your action described, it will never emit it.

> **Keep `AGENT_PROTOCOL.md` in sync.** The console, the bridge, and the
> interpreter all speak the contract in that file, and `server/bridge.mjs`
> literally reads its system prompt out of section 5 at startup. An action that
> exists in `agent_actions.js` but not in `AGENT_PROTOCOL.md` is invisible to the
> model; a `type` documented but not implemented is skipped with a console
> warning. Always update all three places together.

See [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) for the contract and
[`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md) for the end-to-end flow.

---

## 5. Recipe: add a new `helpers.*` function (for `run_code`)

The `run_code` escape hatch executes model-authored JS with `(game, THREE,
helpers)` in scope. `helpers` is built by `createHelpers(game)` in
`src/agent_helpers.js` — a large dictionary of builders, queries, placement,
mutation, effects, and animators. To add one:

1. **Write the function inside `createHelpers`.** Follow the house conventions:
   builders return a `Mesh`/`Group` with shadows already off (wrap with
   `killShadows`) and a material already attached; mutation helpers are the only
   ones with side effects; color args accept hex/`"#rrggbb"`/CSS name/`THREE.Color`
   (use `asColor`).

```js
function spiralStaircase(steps = 12, radius = 3, c = 0xcfc7be) {
  const g = new THREE.Group();
  for (let i = 0; i < steps; i++) {
    const step = box(1.6, 0.2, 0.8, c);          // reuse existing builders
    const a = (i / steps) * TAU_C;
    step.position.set(Math.cos(a) * radius, i * 0.45, Math.sin(a) * radius);
    step.rotation.y = -a;
    g.add(step);
  }
  return killShadows(g);
}
```

2. **Expose it in the returned object** at the bottom of `createHelpers` (the big
   `return { ... }`). If it is not in that dictionary, `run_code` cannot call it.

```js
return {
  // ...existing entries...
  spiralStaircase,
};
```

3. **Document it** in the helpers menu inside `AGENT_PROTOCOL.md` section 5, so
   the model knows it exists and how to call it. (Same sync rule as section 4.)

That's it — `run_code` bodies can now call `helpers.spiralStaircase(...)`. If your
helper registers a per-frame animator, build on the existing `animate(fn, opts)`
machinery (the loop drives it via `_tickAnimators(dt)` from `game.js`).

---

## 6. Recipe: make a new entity intelligent

Any top-level `Object3D` can be given an AI brain — its own periodically-LLM-driven
decider that picks an intent (`idle` / `wander` / `walk_to` / `follow_player` /
`flee_player` / `dance` / `observe` / `chase_target` / `sit` / `jump`), a mood,
and an optional spoken line, executed procedurally between ticks.

### From `run_code` (the common case)

Call `helpers.makeIntelligent(obj, info)` **after** `helpers.addToScene(obj)`, on
the **group** (not a leaf mesh) — the brain assumes `obj.position` is the entity's
feet:

```js
const alien = helpers.groupOf(
  helpers.capsule(0.5, 1.0, '#3aff8a'),
  helpers.sphere(0.55, '#3aff8a', 10)
);
alien.children[1].position.y = 1.6;
alien.position.copy(helpers.groundInFront(8));
helpers.addToScene(alien);
helpers.makeIntelligent(alien, {
  name: 'Zara',
  personality: 'anxious alien tourist who keeps checking a paper map',
  kind: 'alien',
  speed: 1.3,
  owned: true,        // spawned-by-AI: on FIFO eviction, remove from scene too
});
```

`makeIntelligent` is a thin forwarder to `BrainSystem.addBrain(obj, info)`
(`unmakeIntelligent` removes it).

### Directly (engine code)

From inside `Game`-level code you can call `this.brainSystem.addBrain(group,
info)`. This is exactly how `Game._enrollInitialIntelligentNPCs()` turns the first
few pedestrians into intelligent NPCs (with `owned: false`, so eviction only drops
the brain and the ped resumes procedural wandering — it also sets
`group.userData.brainOverride = true` so `PedestrianCrowd` stops fighting the
brain's movement).

### Mind the budget

The registry is hard-capped (default **4**, FIFO) and `addBrain` **always
succeeds** — adding a 5th evicts the oldest. Only mark genuinely living/sentient
things intelligent (creatures, humans, robots); statues, signs, and architecture
should not get brains. Full mechanics in [`./NPC_BRAINS.md`](./NPC_BRAINS.md).

---

## 7. Conventions checklist

Before opening a PR, check your change against the house rules — these are what
keep VICE hostable anywhere and runnable on a laptop:

- [ ] **No build step.** Plain ES modules; it must run by serving the folder and
      refreshing the tab. No bundler, transpiler, or framework.
- [ ] **No binary assets.** No model files, image files, or audio files. Build
      geometry from primitives, draw textures to a `<canvas>`, synthesize audio
      with WebAudio.
- [ ] **ASCII-only source and docs.** Stick to ASCII in code and diagrams (no
      box-drawing or fancy unicode).
- [ ] **Shared singletons.** New entities use a lazy `getShared()` geometry/material
      set with per-color materials memoised in a `Map`. Clone a material before
      recoloring a single instance.
- [ ] **Allocation-free hot paths.** `update(dt)` must not allocate; reuse scratch
      vectors, compare squared distances, keep `sqrt` out of loops.
- [ ] **Shadows off by default.** Only opt a mesh into shadow casting if it
      genuinely needs it; ambient/distant entities never cast.
- [ ] **Distance culling + capped counts.** Gate animation/visibility by distance
      and respect (or add) a hard cap.
- [ ] **Runs on LOW.** The change must hold frame rate on the LOW preset on an
      integrated GPU.
- [ ] **Keep `AGENT_PROTOCOL.md` in sync.** Any new AI action, `helpers.*`
      function, or brain-protocol change must update the catalogue (section 3),
      the system prompt (section 5), and/or the brain protocol (section 7) so the
      console, bridge, and interpreter agree.

For the broader contribution workflow (branching, PRs, code style), see
[`../CONTRIBUTING.md`](../CONTRIBUTING.md).

---

## See also

- [`./WORLD_AND_RENDERING.md`](./WORLD_AND_RENDERING.md) — how the world is built
  and drawn.
- [`./PERFORMANCE.md`](./PERFORMANCE.md) — presets, adaptive scale, and the perf
  disciplines your additions must follow.
- [`./AI_GAME_MASTER.md`](./AI_GAME_MASTER.md) — the AI Game Master end to end.
- [`./NPC_BRAINS.md`](./NPC_BRAINS.md) — the intelligent-NPC brain system.
- [`../AGENT_PROTOCOL.md`](../AGENT_PROTOCOL.md) — the JSON action/brain contract.
- [`./ARCHITECTURE.md`](./ARCHITECTURE.md) and [`../README.md`](../README.md).
