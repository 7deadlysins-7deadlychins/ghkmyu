# Mini GTA 6 — Browser Sandbox

A tiny open-world driving & shooting sandbox built with **Three.js** (rendering),
**Rapier** (WASM physics), **Vite** + **TypeScript**. No backend — it's a static
site that runs entirely in the browser.

## Features
- **Realistic humanoid characters** — players and pedestrians are built from
  capsules/spheres with animated walk cycles (arms + legs swing).
- **Sports cars** — Lamborghini, Ferrari, Porsche, and muscle-car styles plus
  police cruisers, all built from primitives with glass cabins, headlights,
  wheels, and spoilers.
- **Carjacking** — walk up to any car (parked, traffic, or police) and press
  **E** or **ENTER** to get in. If a driver is already inside, they get
  **pushed out** and you take the wheel.
- Third-person character controller (run, sprint, jump) with a follow camera.
- Arcade vehicle physics: drive, steer, top-speed clamp, auto-upright.
- Hitscan weapons (Fist, Pistol, SMG, Rifle) with ammo, reload, tracers.
- Pedestrians that wander and flee when you shoot; traffic AI cars.
- Wanted / police system: commit crimes to raise stars, cops chase and ram.
- 3 missions with cash rewards + localStorage save/load.
- HUD (health/armor/money/wanted/mission) and a live minimap.

## Controls
| Key | Action |
|-----|--------|
| WASD | Move |
| Mouse | Look (click canvas to lock pointer) |
| Ctrl | Run (hold) |
| Space | Jump |
| E / ENTER | Enter car (push out driver) / exit car |
| F | Action / honk |
| 1-4 | Switch weapon |
| R | Reload |
| Left Click | Shoot |

## Run locally
```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # outputs static ./dist
npm run preview  # serve the built dist
```

## Deploy to DigitalOcean App Platform (static site)
1. Push this folder to a GitHub repo.
2. In DigitalOcean → **Apps** → **Create App** → connect the repo.
3. Add a **Static Site** component with:
   - **Build Command:** `npm install && npm run build`
   - **Output Directory:** `dist`
   - **Node version:** 20 (or latest LTS)
4. Leave environment variables empty (the game is client-only).
5. Deploy. The `dist/` folder is served as a static site — no server code needed.

> The Rapier physics engine ships as a WASM file bundled into `dist/assets`, so
> it works on any static host (App Platform, GitHub Pages, Netlify, etc.).

## Project structure
```
index.html              # canvas + HUD markup + START overlay
src/main.ts             # bootstrap, START button, pointer lock
src/core/               # Game orchestrator, Input, Save, Loop
src/systems/            # Physics, Camera, Combat, Wanted, Missions
src/world/              # CityGenerator, World, Traffic
src/entities/           # Player, Vehicle, Weapon, Pedestrians, Police
src/ui/                 # HUD, Minimap
src/assets/materials.ts # shared low-poly materials
```
