# VICE — World & Rendering

How the world is built and drawn. This is the deep dive on `src/world.js` (the
procedural city, sky, ocean, beach, lighting) and the rendering setup in
`src/game.js` (the Three.js renderer, camera, and the shared-singleton pattern
that keeps a whole neon city cheap).

For the per-preset budgets and adaptive quality see
[`./PERFORMANCE.md`](./PERFORMANCE.md). For the full module/symbol index see
[`./CODE_REFERENCE.md`](./CODE_REFERENCE.md). For the system-wide tour see
[`./ARCHITECTURE.md`](./ARCHITECTURE.md).

---

## 0. Everything is generated in-browser

VICE ships **no binary assets**. There is nothing to download, decode, or
import at runtime:

- **No 3D model files.** Every mesh is built from Three.js primitives
  (`BoxGeometry`, `CylinderGeometry`, `ConeGeometry`, `SphereGeometry`,
  `PlaneGeometry`, `LatheGeometry`, `CapsuleGeometry`, `TubeGeometry`,
  `CatmullRomCurve3`) at boot.
- **No image files.** Every texture is drawn to an offscreen `<canvas>` and
  wrapped in a `THREE.CanvasTexture` (building windows, road, sidewalk, sand,
  and the soft particle sprite). The only external fetch is the Three.js module
  itself from a CDN, plus two Google Fonts for the HUD.
- **No audio files.** All sound is synthesized live with the WebAudio API in
  `src/audio.js` (engine drone, synthwave music, blips, impacts).

The practical upshot: the static game is a folder you can serve anywhere, and a
cold tab boots without waiting on a single asset request.

---

## 1. City generation (`src/world.js`)

### 1.1 The `CITY` constants

The entire layout is driven by a handful of tunables at the top of
`src/world.js`:

```js
export const CITY = {
  blockSize: 60,   // metres per block (building area)
  roadWidth: 14,   // metres of road between blocks
  gridSize: 5,     // NxN blocks; smaller = much fewer draw calls
  worldHalf: 0,    // computed
  beachStart: 0,   // computed (z >= beachStart is beach/sea)
};
CITY.cell = CITY.blockSize + CITY.roadWidth;       // 74 m per cell
CITY.worldHalf = (CITY.gridSize * CITY.cell) / 2;  // 185 m
CITY.beachStart = CITY.worldHalf - CITY.roadWidth * 0.5; // 178 m
```

With the shipped defaults that resolves to:

| Constant | Value | Meaning |
| --- | --- | --- |
| `blockSize` | `60` | side length of a buildable block |
| `roadWidth` | `14` | road gap between blocks |
| `gridSize` | `5` | a 5x5 grid of blocks |
| `cell` | `74` | `blockSize + roadWidth` |
| `worldHalf` | `185` | half the world span; playable area is roughly `[-185, 185]` in x and z |
| `beachStart` | `178` | any `z >= 178` is beach/ocean, never paved or built on |

> Note: two other places carry their own world-extent number. `npc_brains.js`
> hardcodes `WORLD_HALF = 260` as a clamp constant (commented "mirrors
> CITY.worldHalf"), and `agent_helpers.js` exposes `helpers.WORLD_HALF` as the
> real `CITY.worldHalf` with a `260` fallback. The authoritative gameplay extent
> is the computed `CITY.worldHalf` (185 with the default grid).

### 1.2 Blocks, roads, sidewalks, lots

`makeLayout(rng)` walks a `gridSize x gridSize` grid and produces:

- `blocks[]` — one entry per block with its centre `{ cx, cz, ix, iz }`. Blocks
  whose far edge would intrude on the beach (`cz + blockSize/2 >= beachStart - 1`)
  are skipped, so the waterfront stays open.
- `nodes[]` — road-centreline points, available for AI traffic routing.

`makeGround(scene, layout)` then lays the surfaces, all sharing as few
geometries and materials as possible:

- A single flat **ground plane** (`groundSize = gridSize*cell + 200`,
  `MeshLambertMaterial` color `0x4a4448`), `receiveShadow = true`.
- **Roads** in a `roadGroup`. Crucially there are only **two road textures**
  (one rotated 90 degrees for horizontal roads, one for vertical) and **two
  materials** total, plus **two shared plane geometries** (`hGeo`, `vGeo`). Every
  horizontal road is the same geometry+material; same for vertical. Horizontal
  roads that would pave the beach are skipped.
- **Sidewalks** in a `sidewalkGroup`: one shared `ringGeo`
  (`blockSize + sidewalkW*2` square, `sidewalkW = 2.2`) and one shared
  `sidewalkMat`, dropped at every block centre. The road texture has painted lane
  lines; the sidewalk texture is a tiled paver grid.

### 1.3 Buildings, heights, the pastel palette, neon

`makeBuildings(scene, layout, rng, obstacles)` fills each block with a **2x2
sub-grid** (`innerSize = blockSize - 4 = 56`, `cellSize = 28`):

- `rng() < 0.18` leaves the lot **empty** (~18% of slots).
- Footprint: `w = cellSize * (0.7 + rng()*0.25)`, `d` likewise.
- Height: `isShort = rng() < 0.4`; short buildings are `rand(6, 14)` m tall,
  the rest `rand(20, 60)` m.
- Each building is a single `BoxGeometry` with a 6-material array ordered
  `[px, nx, py, ny, pz, nz]` — the four side faces get a shared **window
  material** (canvas texture + matching emissive map so lit windows glow), the
  top/bottom get a shared **wall material** tinted from the palette.
- Optional extras: a **cornice** band (`rng() < 0.5`) and a **rooftop AC unit**
  (`rng() < 0.3`), both reusing shared materials.
- Each building also pushes an **AABB obstacle** `{ x, z, hw, hd, h, mesh }`
  into `obstacles[]`. That `mesh` back-reference is what lets the AI Game Master
  recolor or mutate a specific building at runtime.

The **pastel "Vice City" palette** (`BLDG_COLORS`) is ten hues:

| Hex | Name |
| --- | --- |
| `0xff85b6` | pink |
| `0xff5fa2` | hot pink |
| `0xffc1d6` | pale pink |
| `0xa3e5ff` | baby blue |
| `0x6cdde0` | teal |
| `0xfff2c2` | cream |
| `0xffd28a` | peach |
| `0xc9aaff` | lavender |
| `0xffffff` | white |
| `0xb8f0d0` | mint |

**Neon signs** appear on tallish buildings (`h > 25 && rng() < 0.55`). A sign is
a small `Group` of three planes — a dark backing, a bright `MeshBasicMaterial`
glow panel, and an additively-blended halo — bolted to a randomly chosen side
face. Sign colors come from `NEON_COLORS`
(`0xff3ea5`, `0x20e9ff`, `0xff8a3d`, `0xffe85c`, `0xb24bff`). The glow/halo
materials are memoised per color in `getNeonMats(hex)` so a thousand pink signs
share one pair of materials.

### 1.4 Palms, streetlamps, the beach

- **Palms** (`makePalm` / `scatterPalms`): the trunk is a `TubeGeometry` swept
  along a hand-tuned `CatmullRomCurve3`; seven leaf planes fan around the crown
  with a coconut sphere. Palms are scattered along block corners (`rng() < 0.55`)
  and densely down the beach line (`rng() < 0.6`, every 7 m). All palms share one
  geometry/material set via `getPalmShared()`.
- **Streetlamps** (`makeLamp` / `scatterLamps`): a `CylinderGeometry` pole, box
  arm, emissive bulb sphere, and an additive halo sphere, placed at all four
  corners of every block. Shared via `getLampShared()`.
- **Beach** (`makeBeach`): a single sand-textured `PlaneGeometry` sized
  `gridSize*cell + 200` wide by 60 deep, positioned just past `beachStart`,
  `receiveShadow = true`.

---

## 2. Sky — the sunset gradient shader

`makeSky(scene)` builds a large back-side sphere (`SphereGeometry(1500, 20, 10)`,
`side: THREE.BackSide`) with a custom `ShaderMaterial`. The look is a three-stop
vertical gradient with a glowing sun, all driven by uniforms so it can be
recolored live:

| Uniform | Default | Role |
| --- | --- | --- |
| `horizonColor` | `0xff8a3d` (orange) | bottom of the gradient |
| `midColor` | `0xb24bff` (purple) | the band above the horizon |
| `topColor` | `0x1a0640` (deep indigo) | the zenith |
| `sunColor` | `0xfff2c2` (cream) | the sun glow tint |
| `sunDir` | `(0.2, 0.05, -1)` normalized | direction the sun glow points |

The fragment shader maps view direction `y` into `h = clamp(dir.y*0.5+0.5, 0, 1)`,
then:

```glsl
vec3 col = mix(horizonColor, midColor, smoothstep(0.45, 0.7, h));
col = mix(col, topColor, smoothstep(0.75, 1.0, h));        // orange -> purple -> indigo
float sd = max(dot(dir, normalize(sunDir)), 0.0);
float glow = pow(sd, 24.0) * 0.7 + pow(sd, 200.0) * 1.2;   // soft halo + tight core
col += sunColor * glow;
col += sin(h * 60.0) * 0.025 * smoothstep(0.45, 0.7, h);   // faint vaporwave banding
```

So the horizon burns orange, blends up through hot purple, and fades to a deep
indigo zenith, with a cream sun bloom toward `sunDir` — the classic Vice sunset.
`scene.background` is set to `0x150830` as a fallback color behind the dome.

`recolor_sky` (and `helpers.setSky`) simply `.set()` these uniform colors at
runtime — no shader recompile.

---

## 3. Ocean — the animated synthwave shader

`makeOcean(scene)` is a `PlaneGeometry(4000, 4000, 24, 24)` (rotated flat) with a
transparent `ShaderMaterial`, parked just past the beach
(`z = beachStart + size/2 + 30`). Its uniforms:

| Uniform | Default | Role |
| --- | --- | --- |
| `uTime` | `0` | animation clock, advanced every frame |
| `uColor1` | `0x3a1d6e` (deep purple) | trough color |
| `uColor2` | `0xff5fa2` (hot pink) | crest color |
| `uSunDir` | `(0.2, 0.05, -1)` normalized | specular direction |

The **vertex shader** sums three sine waves into the height, giving a rolling
swell:

```glsl
float w1 = sin(p.x*0.05 + uTime*0.6) * 0.4;
float w2 = sin(p.z*0.08 + uTime*0.9) * 0.3;
float w3 = sin((p.x+p.z)*0.03 + uTime*1.3) * 0.5;
p.y += w1 + w2 + w3;
```

The **fragment shader** blends `uColor1 -> uColor2` by height, adds a
`pow(..., 24.0)` sun specular highlight and a faint pink shimmer, and outputs at
`0.94` alpha so the sunset reads through the water.

The waves move because `Game.update(dt)` increments the clock once per frame:

```js
this.world.ocean.material.uniforms.uTime.value += dt;
```

`recolor_ocean` / `helpers.setOcean` swap `uColor1`/`uColor2` live.

---

## 4. Lighting & shadows

`buildWorld` sets up a deliberately cheap dusk lighting rig:

- **HemisphereLight** `(sky 0xffc7e3, ground 0x2a1244, intensity 0.55)` — pink
  sky bounce over a purple ground bounce, the soft ambient fill.
- **DirectionalLight "sun"** `(0xffb478, 1.3)` at `(-120, 80, -160)`. This is the
  only shadow caster. Its shadow is kept cheap on purpose: a **1024x1024** shadow
  map and a **tight orthographic frustum** (`left/right/top/bottom = +/-90`,
  `near 1`, `far 400`, `bias -0.0008`).
- **Fill DirectionalLight** `(0xff7eb6, 0.35)` at `(50, 30, 250)` — a pink
  bounce from the beach side. No shadow.
- **Fog**: `scene.fog = new THREE.FogExp2(0x6f2dbd, 0.0035)` — purple exponential
  haze that hides the world edge and deepens the sunset.

**Shadows are gated by the quality preset.** The renderer's `shadowMap.enabled`
is set to `Q.shadows`, which is `false` on LOW and `true` on MED/HIGH (see
[`./PERFORMANCE.md`](./PERFORMANCE.md)). Even when enabled, only a few things
opt into shadow casting: buildings cast (but do not receive — that saves a lot),
the ground/roads/sidewalks/beach receive, the player car's chassis casts, and a
motorcycle's frame casts. Ambient traffic, pedestrians, dinosaurs, palms, lamps,
neon, and landmarks all keep shadows off entirely.

---

## 5. Rendering setup (`src/game.js`)

### 5.1 The renderer

The `Game` constructor configures a single `THREE.WebGLRenderer`:

```js
this.renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: Q.antialias,          // preset-driven (only HIGH)
  powerPreference: "high-performance",
  stencil: false,                  // no stencil buffer needed
  depth: true,
});
this.renderer.setPixelRatio(Math.min(Q.pixelRatio, window.devicePixelRatio));
this.renderer.setSize(window.innerWidth, window.innerHeight, false);
this.renderer.outputColorSpace = THREE.SRGBColorSpace;
this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
this.renderer.toneMappingExposure = 1.0;
this.renderer.shadowMap.enabled = Q.shadows;
this.renderer.shadowMap.type = THREE.PCFShadowMap;
```

Highlights:

- **Pixel ratio** is capped at the preset value (0.75 on LOW, 1.0 on MED/HIGH)
  and never exceeds the device DPR.
- **Tone mapping** is `ACESFilmicToneMapping` at exposure `1.0`, with
  `SRGBColorSpace` output — this is why neon and emissive materials marked
  `toneMapped: false` (signs, lamp bulbs) read as punchy and not washed out.
- **Shadow map** type is `PCFShadowMap` (cheaper than the soft variant).
- **Render scale** (separate from pixel ratio) is handled by `onResize()`, which
  sizes the drawing buffer to `innerWidth * renderScale` while CSS keeps the
  canvas fullscreen — the backing buffer can shrink without the page reflowing.
  See adaptive render-scale in [`./PERFORMANCE.md`](./PERFORMANCE.md).

### 5.2 The scene & camera

- `this.scene.background = new THREE.Color(0x150830)` (deep purple behind the
  sky dome).
- `this.camera = new THREE.PerspectiveCamera(72, innerWidth/innerHeight, 0.1, 1500)`
  — a 72-degree FOV, near plane `0.1`, far plane `1500` (matching the sky sphere
  radius). Initial position `(0, 6, 12)`; the camera is then driven by
  `updateCamera(dt)` in third- or first-person.

### 5.3 The importmap (Three.js r160 from CDN)

`index.html` pins Three.js with an importmap — no bundler, no local copy:

```html
<script type="importmap">
  {
    "imports": {
      "three": "https://unpkg.com/three@0.160.0/build/three.module.js",
      "three/addons/": "https://unpkg.com/three@0.160.0/examples/jsm/"
    }
  }
</script>
```

That is Three.js **r160** (`0.160.0`). Every `import * as THREE from "three"` in
`src/` resolves through this map, so upgrading Three.js is a one-line edit here.

---

## 6. The shared-singleton geometry/material pattern

The single most important performance idea in the codebase: **one geometry and
one material, reused across many meshes**, instead of cloning per instance. Fewer
distinct materials means fewer shader-program switches and GPU state changes;
fewer distinct geometries means less buffer memory and fewer uploads.

The pattern is always the same — a lazily-initialised module-level singleton
behind a `getShared()`-style accessor, with per-color materials memoised in a
`Map`:

```
            getShared()   (lazy, built once per module)
                  |
   +--------------+--------------+--------------+
   |              |              |              |
 chassisGeo     wheelGeo      trimMat      bodyMats (Map: color -> material)
   |              |              |              |
   +--------------+--------------+--------------+
                  |
        Vehicle #1, Vehicle #2, ... Vehicle #N
        (every Mesh points at the SAME geo + mat objects)
```

Where it shows up:

- `world.js`: `getPalmShared()`, `getLampShared()`, `getNeonMats(hex)`, plus the
  building `sharedSideMats` / `sharedWallMats` / `sharedCorniceMats` /
  `sharedRoofMat` and the two-texture/two-material road scheme.
- `vehicle.js`: `getShared()` collapses ~13 materials x N cars down to ~13 total;
  `getBodyMat(color)` memoises body paint so two pink cars share one material.
- `motorcycle.js`: `getMotoShared()`, same idea, with geometries pre-rotated so
  no per-instance Euler is needed.
- `pedestrians.js`: one geometry set + a `materialsByColor` map.
- `dinos/*.js`: per-species geometry buckets + a `_matCache` keyed by
  `(color, emissive)`.
- `landmarks.js`: a `_matCache` keyed by the full visible state and a
  per-kind `_sharedByKind` geometry bucket.

**The one rule this pattern forces:** because materials are shared, any code that
recolors a single object must **clone the material first** — otherwise the whole
city changes at once. See `ActionInterpreter._applyMatColor` and
`helpers.recolor`, which both clone before touching `.color`. (`setHeadlights`
deliberately does *not* clone — toggling the shared emissive headlight material
flips every car's lights together for a global day/night effect.)

---

## 7. Audio — the procedural WebAudio engine

Sound is part of "rendering the experience," and like everything else it is
synthesized in-browser with zero audio files. `src/audio.js`'s `AudioEngine`
lazily builds an `AudioContext` on `start()` (browsers require a user gesture),
hangs everything off a master gain (`0.65`), and exposes:

- **Engine drone** (`_buildEngine` / `setEngine(throttle, speedFrac)`): a
  sawtooth + square + sub-sine stack through a lowpass `BiquadFilter`, whose
  frequency and gain are ramped from RPM. `Game.update` feeds it the car's speed
  fraction while driving and calls `silenceEngine()` on foot.
- **Synthwave music** (`_buildMusic`): a sawtooth bass through a lowpass filter
  plus a plucked triangle lead, stepping an 8-note C-minor-pentatonic pattern at
  96 BPM via `setInterval`. Volume starts low (`setMusicVolume(0.06)`).
- **One-shots**: `impact(strength)` plays a short filtered noise burst (built
  from a procedurally filled buffer) for collisions; `blip()` is a quick square
  beep for pickups, entering cars, and confetti.

All of it is nodes and oscillators — there is no sample to load, so audio "just
works" the instant the player clicks into the game.

---

## See also

- [`./PERFORMANCE.md`](./PERFORMANCE.md) — quality presets, adaptive render
  scale, dt clamping, entity-level perf techniques.
- [`./EXTENDING.md`](./EXTENDING.md) — recipes for adding vehicles, dinosaurs,
  landmarks, AI actions, and helpers.
- [`./ARCHITECTURE.md`](./ARCHITECTURE.md) — the full system tour.
- [`./CODE_REFERENCE.md`](./CODE_REFERENCE.md) — module/symbol index.
