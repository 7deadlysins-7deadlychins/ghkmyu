# CITYFIRE

An open-world first-person shooter prototype: a compact 1.2 × 1.2 km city, drivable
traffic, pedestrians who panic, gangs who shoot back, a five-star wanted system,
three missions, a gun shop and a day/night cycle — all generated in code.

Built with **Three.js** running directly in the browser. No build step, no bundler,
no external assets: every texture, model, sound and animation is produced at runtime.

---

## Running it

```bash
npm install
```

```bash
npm start
```

Then open **http://localhost:8080** and click **NEW GAME**. Click the screen to
capture the mouse.

Requirements: Node 16+ and any WebGL-capable browser (Chrome, Edge, Firefox, Safari).
`npm install` pulls exactly one dependency, `three`. The server is a ~50-line
zero-dependency static file server; any static server works if you prefer your own.

---

## Controls

| Input | Action |
| --- | --- |
| `W A S D` | Move |
| `Mouse` | Look |
| `Left Mouse` | Fire |
| `Right Mouse` | Aim down sights |
| `Shift` | Sprint |
| `Space` | Jump — handbrake while driving |
| `C` / `Ctrl` | Crouch |
| `E` | Interact — shops, missions, pickups |
| `F` | Enter / exit vehicle |
| `R` | Reload |
| `1 2 3 4` | Weapon slots |
| `Q` | Previous weapon |
| `Mouse Wheel` | Cycle weapons |
| `V` | Vehicle camera (third / first person) |
| `H` | Horn |
| `Tab` | Inventory |
| `M` | Map |
| `Esc` | Pause / settings |

---

## The first five minutes

You spawn outside the **safe house** in Marrow Park with a pistol, 15 + 90 rounds
and $500. An orange beam next to you is the first job. Yellow beams are active
objectives; the radar and the `M` map show shops, police and your target.

Shooting a civilian near a witness gets you a star. Stars bring police; police at
one star try to *arrest* you, at two or more they shoot. To escape, break line of
sight and get outside the dashed search circle on the radar — reinforcements stop
being dispatched the moment they lose track of you.

---

## What's in it

**World** — 15 × 15 city blocks across four districts with distinct architecture and
props: **Kestrel Heights** (downtown towers, plaza, fountain), **Marrow Park**
(houses, apartments, trees, parks), **Ironvale** (warehouses, container yards,
loading docks, chain-link fencing) and the **Dust Flats** outskirts (gas stations,
ruins, scrub, pylons, perimeter highway). Roads carry lane markings, crosswalks and
working traffic lights. Streets are dressed with lamps, benches, bins, hydrants,
dumpsters, signage, barriers and parked cars. Five buildings have walk-in interiors.

**Day/night cycle** — an 18-minute day. The sun arcs, the sky and fog recolour
through dusk, stars come out, building windows light up, street lamps pool light on
the tarmac and cars turn their headlights on.

**Combat** — four weapons (pistol, SMG, rifle, shotgun) with individual damage,
fire rate, magazine, reload, spread, bloom and recoil. Recoil is part spring-back
punch and part real climb you have to fight. Hitscan with head (2×) / torso (1×) /
limb (0.7×) zones and distance falloff. Muzzle flashes, tracers, ejected shell
casings, bullet-hole decals, sparks, blood, hit markers and headshot chimes.

**View model** — every weapon is a procedural model with idle sway, walk bob, firing
kick, recoil recovery, reload animation (magazine drops, slide cycles, shotgun pump),
weapon-switch raise/lower, ADS blending, and it lowers when you walk into a wall.

**NPCs** — pedestrians with randomised speed, clothing, appearance and reaction delay
running an IDLE / WANDER / INVESTIGATE / FLEE / COWER / DEAD state machine. They walk
the sidewalks, react to gunfire, scatter, and some phone the police. Gang enemies run
PATROL → SUSPICIOUS → ALERT → ATTACK → SEARCH → PATROL, take burst-fire shots with
accuracy scaled by range and your movement, strafe, reposition, lose you and search
your last known position.

**Police & wanted** — five star levels driven by a heat value. Crimes are weighted
(assault, murder, GTA, cop killing, destruction) and only count when witnessed.
Higher levels field more officers with better weapons, more cruisers and roadblocks
thrown across the road ahead of you. Police work from a shared last-known position
and a search circle; they do not magically know where you are.

**Vehicles** — five chassis (sedan, sports, van, pickup, cruiser) with arcade physics:
acceleration curves, braking, reverse, speed-sensitive steering, lateral grip and
handbrake drifting, two-point chassis collision, damage, smoke and explosions. Enter
any car, steal it in front of a witness and take the heat. Third- and first-person
driving cameras, engine and siren audio, skid marks, horn.

**Traffic** — cars navigate the road graph, keep to the right-hand lane, stop at red
lights, brake for cars and pedestrians ahead, and despawn when far away.

**Missions** — three multi-stage jobs with markers, objective HUD, distance readout,
success, failure and rewards: *The Package* ($1,000), *Hot Wheels* ($1,500) and
*Cleanup* ($2,500).

**Economy** — start with $500. Five shop types: gun shop (weapons, ammo, armor),
convenience store and fuel stop (health, armor, ammo), garage (repairs), and the safe
house (free rest and save). Dying costs 10% of your cash; getting busted costs 15%.

**Audio** — entirely synthesized with the WebAudio API: per-weapon gunshots with
distance tails, reloads, footsteps, impacts by surface, explosions, crashes, NPC
barks, engine tone tied to RPM, two-tone sirens, horn, skids, UI clicks and a wanted
sting. Positioned with distance attenuation and stereo panning. If WebAudio is
unavailable the game runs silently rather than failing.

**HUD** — health/armor bars, ammo, weapon slots, money, wanted stars, mission
objective and distance, dynamic crosshair that opens with your spread, hit markers,
directional damage indicator, low-health pulse, toasts, banners, rotating radar and a
full district map.

**Save system** — `localStorage`. Persists money, weapons, ammunition, completed
missions, health, armor and position. Settings (sensitivity, volume, FOV, quality,
head bob, invert Y) save separately.

---

## Project layout

```
index.html          page shell, HUD markup, import map
styles.css          all UI styling
server.js           zero-dependency static server
src/
  main.js           entry point + WebGL capability check
  core/
    Game.js             renderer, frame loop, system wiring, interaction, death
    InputManager.js     keyboard/mouse state, pointer lock
    AudioManager.js     procedural WebAudio synthesis
    SaveSystem.js       localStorage persistence
    Utils.js            math, seeded RNG, pooling, canvas textures
  world/
    CityLayout.js       districts, road graph, block plans, POIs
    WorldGenerator.js   geometry, props, lighting, day/night cycle
    Materials.js        procedural textures and shared materials
    Collision.js        spatial-hash AABB collision and raycasting
    Props.js            geometry merging and instanced batching
  player/Player.js      movement, collision, camera feel, health
  weapons/
    WeaponDefs.js       weapon statistics
    WeaponSystem.js     firing, ammo, reload, hitscan resolution
    ViewModel.js        procedural weapon models and animation
  npc/
    Character.js        shared humanoid: pose, health, hitboxes, steering
    CharacterRenderer.js instanced body-part rendering
    Combatant.js        burst fire, accuracy model, combat movement
    Pedestrian.js       civilian AI
    EnemyAI.js          gang AI
    PoliceAI.js         police AI
    NPCManager.js       spawning, culling, raycasts, noise propagation
  vehicles/
    Vehicle.js          arcade physics and damage
    VehicleRenderer.js  instanced car rendering
    VehicleManager.js   traffic AI, pursuit, enter/exit, driving camera
  systems/
    WantedSystem.js     heat, stars, dispatch, search behaviour
    MissionSystem.js    mission definitions, objectives, markers
    Economy.js          money and shop catalogues
    EffectsManager.js   pooled particles, decals, tracers, casings
  ui/
    UIManager.js        HUD, radar, map, shop, inventory
    Menus.js            pause menu, settings, start screen
```

---

## Performance

Everything static is merged or instanced. The entire city — buildings, roads,
sidewalks, ~900 street lamps, hundreds of trees and props, every NPC and every car —
renders in **under 100 draw calls at roughly 270k triangles**. NPCs are drawn with
eight instanced meshes total (one per body part) while keeping full limb animation;
cars use six. A 100-second stress test with a five-star chase, explosions and full
traffic held **~1.8 ms per simulated frame** with no geometry, texture or scene-graph
growth.

AI updates are distance-tiered, NPCs and vehicles despawn beyond range, particles and
decals are pooled, and only the two nearest shop lights are ever enabled.

Graphics quality can be changed in `Esc → Settings`; **Low** disables shadows, thins
prop density and pulls the fog in.

---

## Notes and known limits

- The city is deterministic — the same seed always builds the same layout.
- Cars collide as two circles rather than true boxes; glancing hits on a corner can
  scrub off a little more speed than they should.
- Deaths use an animated fall rather than a physical ragdoll.
- Pedestrians route by steering and obstacle avoidance, not a navigation mesh, so
  they occasionally cross a road where a person wouldn't.
- Graphics quality changes apply fully on the next reload (shadows and fog update
  immediately; prop density is baked at world generation).
