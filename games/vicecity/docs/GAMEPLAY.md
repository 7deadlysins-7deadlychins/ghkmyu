# VICE Gameplay Guide

Everything you need to actually play VICE: the full control scheme, on-foot and driving
mechanics, the heads-up display, collectibles, the dinosaurs roaming the map, and the ambient
city around you. New to the game? Start with [Getting Started](./GETTING_STARTED.md) first.

---

## Controls

These are the in-game bindings. On foot, `W A S D` move you relative to the camera; in a
vehicle the same keys drive it.

| Key | On foot | In a vehicle |
| --- | --- | --- |
| `W` `A` `S` `D` | Move (camera-relative) | `W` accelerate, `S` brake / reverse, `A` `D` steer |
| `Mouse` | Look around (click to lock the pointer) | Look around / chase camera |
| `Shift` | Sprint | Boost (raises top speed) |
| `Space` | Jump | Handbrake / brake |
| `F` | Enter a vehicle (when near one) | Exit the vehicle |
| `C` | Toggle 1st / 3rd person camera | Toggle 1st / 3rd person camera |
| `R` | Respawn (return to city center) | Flip the car upright |
| `Esc` | Release the mouse pointer | Release the mouse pointer |
| `` ` `` (backtick) | Open / close the AI Game Master | Open / close the AI Game Master |

> [!NOTE]
> Click the screen once after starting to lock your mouse for looking around. Press `Esc` any
> time to free the cursor. Both `Shift` keys (left and right) work for sprint/boost.

---

## On foot

You start each session on a sidewalk near a parked car, on foot.

- **Move** with `W A S D`. Movement is relative to where the camera is pointing, so you always
  walk where you are looking.
- **Sprint** by holding `Shift` - you accelerate from a walk to a run. Let go to ease back down.
- **Look** with the mouse once you have clicked to lock the pointer.
- **Camera modes:** press `C` to toggle between **third person** (the default, camera floating
  behind your character) and **first person** (through your character's eyes). The toggle works
  on foot and while driving.
- **Respawn:** press `R` on foot to teleport back to the center of the city if you ever get
  stuck or wander too far.

You collide with buildings, so you cannot walk through walls - but the city's roads and
sidewalks are wide open for exploring.

---

## Driving

Press `F` while standing within a few meters of a parked vehicle to hop in. A prompt -
**"Press F to enter vehicle"** - appears whenever you are close enough.

### Vehicle types

The city is dotted with parked vehicles in three flavors:

- **Convertible** - an open-top art-deco cruiser. The classic VICE ride.
- **Coupe** - a hard-top car that handles like the convertible.
- **Motorcycle** - quicker and nimbler than the cars (higher top speed, sharper steering), it
  leans hard into corners and can pop a wheelie under heavy acceleration or a stoppie under hard
  braking. Because it is narrower, it threads between obstacles a car cannot. A rider appears on
  the bike when you mount it.

Cars top out around **80 mph**; the motorcycle is faster at roughly **94 mph** - and both go
well beyond that while boosting.

### Driving mechanics

- **Throttle / reverse:** `W` accelerates; `S` brakes, then reverses once you have stopped.
- **Steer:** `A` and `D`. The steering tightens up at low speed so you can pivot in place.
- **Boost:** hold `Shift` to raise the vehicle's top speed by about 35 percent - great for long
  straightaways and ring roads.
- **Handbrake / brake:** hold `Space` to scrub speed quickly and slide.
- **Flip:** rolled or flipped the car? Press `R` to reset it upright where it sits.
- **Exit:** press `F` to step out; you appear at the side of the vehicle.

Drive hard and you will kick up **tire smoke** on sharp turns and braking, puff **exhaust** from
the back, and throw **sparks** on a heavy impact - all reflected in the engine audio that rises
and falls with your speed.

### The speedometer

While driving, the bottom-right HUD shows a speedometer with your speed in **MPH** and the
current **gear**:

- `D` - moving forward (drive)
- `N` - stopped or coasting near zero (neutral)
- `R` - moving backward (reverse)

---

## The HUD explained

The heads-up display only appears once you are in the city. Here is every piece, corner by
corner.

**Top-left**

- **VICE** brand badge.
- **Status line** - reads `On foot`, `Driving`, or `Riding` (on a motorcycle) so you always
  know your current mode.

**Top-right**

- **Clock** - the in-game time of day in 24-hour `HH:MM`. It starts at dusk (around `19:30`)
  and advances slowly (roughly 8 real minutes per in-game hour) through the day-night cycle.
- **Cash** - your running total in dollars, e.g. `$0`.
- **Wanted** - your wanted level as stars (one to five), or a dash (`-`) when you are clean.

**Bottom-left**

- **Health** bar - your character's condition.
- **Armor** bar - your protective layer.

**Bottom-right**

- **Speedometer** - appears only while driving (see above): big MPH number plus the gear.
- **Minimap** - a rotating circular map of your surroundings (about a 220 m radius). It spins so
  that "up" is always the direction you are facing, with you fixed in the center.

**Center / popups**

- **Prompt** - context hints like "Press F to enter vehicle".
- **Toast** - short pop-up messages for events: collecting cash, splatting a Compy, camera
  changes, AI Game Master narration, and so on.

### Reading the minimap

The minimap blips are color-coded:

```
Legend
------
white arrow (center)  -> you (always points up = forward)
faint white lines     -> roads / the street grid
sand-colored band     -> the beach
blue band             -> the ocean beyond the beach
pink/magenta rects     -> buildings
cyan dots             -> traffic cars
green dots            -> ground dinosaurs
  - big bold dot + white outline -> T-Rex or Brachiosaurus
  - small green dot              -> other ground dinos
lime-green triangles  -> flying dinosaurs
```

---

## Pickups: pink stars

Scattered around the city are spinning, bobbing **pink neon stars** wrapped in a glowing halo.

- Each star is worth **$100**.
- They spawn on the **sidewalks of city blocks** (never out on the sand or in the ocean).
- Collect one by walking or driving within about **2 meters** of it - you get a burst of
  confetti, a chime, and a toast showing your reward and how many stars remain.
- **Collect every star** and after a short pause the whole set **respawns across the city** in
  fresh spots, so there is always more to grab. How many exist at once depends on your quality
  preset (8 on LOW, 12 on MEDIUM, 14 on HIGH).

---

## Dinosaurs

Yes, dinosaurs roam Vice City. There are **11 species** across three families, spawned as a
weighted mix - the tiny ones are common, the T-Rex is rare and special.

| Large ground | Small / medium ground | Flying |
| --- | --- | --- |
| T-Rex | Stegosaurus | Pteranodon |
| Brachiosaurus | Ankylosaurus | Quetzalcoatlus |
| Triceratops | Velociraptor | Microraptor |
| | Parasaurolophus | |
| | Compsognathus | |

### How they behave

- **Ground dinos wander** between random waypoints around the map, each at its own pace. The
  chicken-sized **Compsognathus** and the **Velociraptor** are fast and skittery; the
  **Brachiosaurus** and armored **Ankylosaurus** lumber slowly; the **T-Rex** stomps along with
  a perpetually chewing jaw; **Triceratops**, **Stegosaurus**, and **Parasaurolophus** amble in
  between.
- **Flying dinos orbit** lazy circles overhead at species-specific altitudes: the **Microraptor**
  flutters low (around 20-35 m) with a frantic four-wing flap, the **Pteranodon** cruises at mid
  altitude (around 50-90 m), and the giant **Quetzalcoatlus** soars high (around 80-120 m),
  mostly gliding with the occasional deep wingbeat. They bank into their turns and slowly drift
  their orbits so they never trace the exact same lap twice.
- They all appear as **blips on the minimap** (green for ground, lime-green triangles for
  fliers - the T-Rex and Brachiosaurus get a bigger outlined dot).

### The Compy car-squash reward

The **Compsognathus** is the tiny, chicken-sized dino - and the only one you can flatten. Drive
over one at speed and you splat it for **+$25 and +1 wanted star** (a toast reads
"Compy splat! +$25"). It is the quickest cash-and-crime combo in the game.

Want the deep dive on how creatures and pedestrians think? See
[NPC Brains](./NPC_BRAINS.md) and the [AI Game Master](./AI_GAME_MASTER.md).

---

## Cash and the wanted level

- **Cash** comes from three places: **$100** per pink star, **$25** per squashed Compy, and a
  tiny trickle while you drive (faster driving earns slightly more).
- **Wanted level** runs from 0 to 5 stars. You earn a star for **running over a pedestrian** at
  speed or for **squashing a Compy**. Behave for a while and your stars **cool off**
  automatically (one drops roughly every 12 seconds of staying out of trouble).

---

## The ambient world

The city is alive even when you are standing still:

- **Traffic** - ambient cars cruise the lane grid (more of them on higher presets).
- **Helicopters** - patrol the skyline overhead.
- **Pedestrians** - stroll the sidewalks. A handful of them are **intelligent AI NPCs** with
  their own moods and neon speech bubbles (see [NPC Brains](./NPC_BRAINS.md)). Clip one with a
  car at speed and they vanish in a puff of pink - and your wanted level ticks up.
- **The sunset, forever** - a pink-to-purple-to-orange sky shader hangs over an animated
  synthwave ocean. The clock starts at dusk and drifts through the day-night cycle as you play.

---

## Tips and fun things to try

- **Grab a motorcycle** and weave between buildings - it is narrower and faster than the cars.
- **Hunt a Compsognathus** for the fastest $25 in town (mind the wanted star).
- **Sweep the city for every pink star** to trigger a full respawn wave - a quick $800 to
  $1,400 depending on your preset.
- **Switch to first person** with `C` for a cockpit-style cruise straight into the sunset.
- **Hold boost** (`Shift`) down a long ring road and watch the speedometer climb.
- **Find the rare T-Rex** stomping around, or look up for a giant Quetzalcoatlus gliding past.
- **Roll your car?** Tap `R` to flip it back upright and keep going.
- **Open the AI Game Master** (`` ` ``) and ask for something absurd - floating cars, a rainbow
  road, a Taj Mahal next door. See [AI Game Master](./AI_GAME_MASTER.md).

---

## Where to next

- **[Getting Started](./GETTING_STARTED.md)** - install and run VICE.
- **[FAQ](./FAQ.md)** - quick answers.
- **[AI Game Master](./AI_GAME_MASTER.md)** - rewrite the world in plain English.
- **[NPC Brains](./NPC_BRAINS.md)** - how the creatures and pedestrians think.
- **[Performance](./PERFORMANCE.md)** - tuning for more frames.
