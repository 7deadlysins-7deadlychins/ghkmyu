# CITYFIRE — working notes

Open-world FPS prototype. Three.js, no build step, one dependency (`three`).
Everything — geometry, textures, audio, animation — is generated at runtime.

`README.md` is the player-facing document (controls, features). This file is for
whoever is *working on* the code.

---

## Run and verify

```bash
npm install && npm start     # http://localhost:8080
```

`server.js` is a zero-dependency static server. `index.html` uses an import map
pointing at `node_modules/three` — so the server must be rooted at the project
directory, and `npm install` must have run.

### Headless test harness

The whole game can be driven from the browser console without a visible window.
This is how every system was validated; use it instead of playing by hand.

```js
const g = window.CITYFIRE;                    // the Game instance
const sim   = (n=60, dt=1/60) => { for (let i=0;i<n;i++){ g.tick(dt); g.renderer.render(g.scene,g.camera); g.input.endFrame(); } };
const press = (c) => g.input.pressed.add(c);  // edge-triggered (one frame)
const hold  = (c, on=true) => on ? g.input.keys.add(c) : g.input.keys.delete(c);

g.startNewGame();
sim(60);                                       // 1 second
hold('KeyW'); sim(120); hold('KeyW', false);   // walk forward 2 seconds
g.player.position;                             // assert on real state
```

Firing needs the mouse flags set on the same frame:

```js
g.input.mouse.left = true; g.input.mousePressed.left = true;
g.tick(1/60); g.input.endFrame();
```

Useful shortcuts for setting up scenarios: `g.player.teleport(x, z)`,
`g.npcs.spawnEnemy(x, z)`, `g.vehicles.spawnMissionCar('sports', x, z, heading)`,
`g.wanted.setLevel(n)`, `g.economy.setMoney(n)`, `g.missions.nextAvailable()`.

**Caveat:** the real `requestAnimationFrame` loop keeps running and also calls
`input.endFrame()`, so it can eat a queued `press()` before your manual `tick()`
sees it. If an edge-triggered input test flakes, call the handler directly
(`g._handleGlobalKeys()`) rather than chasing it.

**Timing gotcha:** after a mission completes there is a 4-second
`missions._startCooldown` before the next start marker arms. Tests that chain
missions must `sim(300)` between them.

---

## Architecture

`Game` (`src/core/Game.js`) owns the renderer and every system, and passes itself
to all of them. Systems reach each other through `game.*` rather than importing
one another. Frame order in `Game.update()` matters:

```
input → player → weapons → npcs → vehicles → wanted → missions → effects → world → interaction → ui
```

`Game.tick()` is separate from `Game._loop()` so it can be stepped manually (see
the harness above). `_loop()` wraps `tick()` in try/catch so one bad frame never
kills the game.

### Non-obvious contracts

**Collision is custom, not Three.js raycasting.** `world.collision` is a uniform
spatial hash of AABBs (`src/world/Collision.js`). Use it for everything:
`resolveActor(pos, radius, height, stepHeight)` (mutates `pos`, returns ground
info), `raycast(origin, dir, maxDist)` (returns a **shared, reused** result
object — copy what you need), `isClear(...)`, `lineOfSight(a, b)`,
`groundHeightAt(x, z)`. Never add scene-graph raycasting; it would be far slower
and would miss the instanced meshes.

**Bullets test three systems and take the nearest hit** — see
`WeaponSystem._resolveShot`: static world → `npcs.raycast` (three hit spheres per
character: head / torso / limb) → `vehicles.raycast` (oriented boxes). Anything
new that should be shootable must be added to that chain.

**NPCs and vehicles are instanced, not individual meshes.** All characters render
through 8 `InstancedMesh`es (one per body part) in `CharacterRenderer`; a *single
shared* `Rig` of `Object3D`s is posed for each character in turn and its world
matrices are copied into the instance buffers. Cars work the same way via
`VehicleRenderer` + `VehicleRig`. **Do not give an NPC or a car its own mesh** —
that is how you turn 90 draw calls into 500. Render slots come from a free list
(`renderer.acquire()` / `.release()`); leaking one leaks a visible body forever.

**Static world geometry is merged or instanced.** `MeshBuilder` groups geometries
by material key and merges them at the end; `InstancedBatch` handles repeated
props. Every geometry inside one merge group must have *identical attributes* —
if one has a `color` attribute they all must, or `mergeGeometries` throws.

**Canvas textures must be tagged sRGB.** Use `makeCanvasTexture()` from
`core/Utils.js`, which sets `colorSpace = THREE.SRGBColorSpace`. Creating a
`THREE.CanvasTexture` directly without it makes the whole scene wash out — this
was a real bug.

**The camera is added to the scene** (`Game._initRenderer`) because the weapon
view model is a child of it. Removing that line makes the gun invisible.

**Vehicle local frame:** nose is local `-Z`, right-hand side is local `+X`. Use
`vehicle.toLocal(dx, dz)` / `toWorld(lx, lz)` instead of hand-rolling sin/cos —
sign errors here caused several bugs (lane offsets, run-over detection, hit boxes).

**`input.hit(code)` is edge-triggered** and cleared by `input.endFrame()`, which
the loop calls last. `input.down(code)` is level-triggered and respects
`input.enabled`; `hit()` deliberately does not, so menus still receive keys.

### The wanted system's one critical rule

`WantedSystem._dispatch()` refuses to send reinforcements when
`elapsed - lastSeenAt > 6`. This is what makes escaping possible at all — without
it, fresh officers spawn next to the player, immediately re-spot them, and the
stars never drop. `addHeat()` refreshes `lastSeenAt` because a reported crime
gives dispatch your location, which is also what lets the *first* wave roll out
when `lastSeenAt` is still `-999`. If you touch dispatch, re-test escaping.

Police only know the player's position while `anyPoliceSeesPlayer()` is true;
otherwise they work `wanted.searchPoint` + `searchRadius`.

---

## Where to tune things

| What | File |
| --- | --- |
| Weapon damage, RPM, spread, recoil, prices | `weapons/WeaponDefs.js` |
| Car speed, grip, handling, health, colours | `vehicles/Vehicle.js` → `VEHICLE_TYPES` |
| Crime weights, star thresholds, dispatch sizes | `systems/WantedSystem.js` |
| Shop stock and prices | `systems/Economy.js` → `SHOP_CATALOGUES` |
| Mission steps and rewards | `systems/MissionSystem.js` → `buildMissions()` |
| Player speed, jump, camera feel | `player/Player.js` |
| Enemy accuracy / burst pacing | `npc/Combatant.js`, per-tier guns in `EnemyAI.js` / `PoliceAI.js` |
| Population caps | `npc/NPCManager.js`, `vehicles/VehicleManager.js` constructors |
| City size, block pitch, road widths | `world/CityLayout.js` → `CITY` |
| District mix and block types | `world/CityLayout.js` → `_planBlocks()` |
| Lighting, fog, day length | `world/WorldGenerator.js` (`_buildSkyAndLight`, `update`) |

The city is deterministic: seed `20260815` in `CityLayout`. Changing it reshapes
every block, which moves the hand-placed landmarks in `_placePOIs()` (they are
addressed by block index like `'4,4'`, so they follow the grid, but the
surrounding district type will change).

---

## Performance baseline

Measured with the harness under a five-star chase with full traffic:

- **~94 draw calls, ~270k triangles** for the entire visible city
- **~1.8 ms** per simulated frame (sim + render)
- Geometry / texture / scene-child counts flat over 100 simulated seconds

If draw calls jump past ~150, something started creating per-entity meshes.
If geometry count climbs over time, something is creating geometry per frame or
failing to release a render slot.

AI is distance-tiered (`NPCManager._tickNpc`: full rate under 70 m, every 2nd
frame to 120 m, every 4th beyond). NPCs despawn past ~155 m, cars past 260 m.
Only the two nearest shop point-lights are ever enabled.

---

## Known limits / next steps

- Cars collide as two circles (front and rear axle), not true boxes; corner
  impacts scrub a little more speed than they should.
- Deaths are an animated fall, not a physical ragdoll.
- Pedestrians steer and avoid obstacles rather than following a navmesh, so they
  sometimes cross a road where a person wouldn't.
- Graphics quality applies shadows and fog live, but prop density is baked at
  world generation, so Low needs a reload for full effect.
- No sniper or melee weapon (`WeaponDefs` is a plain table — adding one is data
  plus a model case in `ViewModel.buildWeapon`).
- Missions are hand-authored in one `buildMissions()` array. A fourth mission is
  a new object with `steps[]`; each step needs `text`, `getTarget`, `update`
  returning `'complete'` / `'fail'` / `null`.
- Traffic does not yield at uncontrolled junctions, only at signals.

---

## House rules

- No TODO placeholders or empty functions — if a system is listed, it works.
- No external assets. Anything visual or audible must be generated in code.
- Every optional resource needs a fallback: audio no-ops without WebAudio, saving
  no-ops without `localStorage`, and `main.js` shows a readable error panel rather
  than a black screen.
- Keep the console clean. Zero errors and zero warnings is the passing bar.
