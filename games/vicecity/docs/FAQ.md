# VICE FAQ

Quick answers to the questions people ask most. For step-by-step setup see
[Getting Started](./GETTING_STARTED.md); for controls and mechanics see the
[Gameplay Guide](./GAMEPLAY.md).

---

## General

**Is VICE free and open source?**
Yes. VICE is released under the **MIT license** - free to play, read, fork, and build on, as
long as you keep the license notice. See the [LICENSE](../LICENSE) and the
[README](../README.md).

**Do I need to install anything?**
No build step, no bundler, no `npm install`. The whole game is static files plus a CDN link to
Three.js. You just need to serve the folder over HTTP with any tiny static server (Python's
`http.server`, `npm start`, or `npx serve` all work). **Node.js 18+** is only required if you
use `npm start` or run the optional AI bridge. Full details in
[Getting Started](./GETTING_STARTED.md).

**Which browsers are supported?**
Any modern browser with **WebGL2** - Chrome, Edge, Brave, Arc, Opera, and current Firefox and
Safari. A Chromium-based browser is the smoothest experience.

**Does it work on mobile?**
Not yet. VICE needs a keyboard and mouse, and there are no touch controls today. The renderer
itself may load on a phone, but you will not be able to play. Touch and gamepad support are on
the roadmap.

**Is there a live demo?**
Yes - the core game is hosted on GitHub Pages at
`https://sumitaich1998.github.io/ai-game-engine/`. The demo plays fully; only the AI Game Master needs the
local bridge (below), since that part runs on your own machine.

**Where do the graphics and sounds come from? There are no asset files.**
Everything - every building, texture, dinosaur, sound effect, and the synthwave music - is
**generated in your browser** from code. No 3D models, no audio files, no image downloads. The
entire world is roughly 300 KB of JavaScript plus Three.js from a CDN.

---

## The AI Game Master

**Do I need the AI bridge to play?**
No. The entire game - driving, dinosaurs, pickups, the city - runs without it. The AI Game
Master is an **optional** layer. Turn it on only if you want to rewrite the world by typing
commands in plain English.

**What model powers the AI Game Master?**
Prompts are piped through the **[Cursor Agent CLI](https://cursor.com/)** running on your own
machine, using Opus-class reasoning, which returns a strict JSON action list the game applies
live. The backend is swappable in principle. See [AI Game Master](./AI_GAME_MASTER.md) and the
[AGENT_PROTOCOL.md](../AGENT_PROTOCOL.md) contract for the full picture.

**Is my data sent anywhere?**
The base static game sends **nothing** - no telemetry, no analytics. When you choose to run the
bridge, your typed prompt plus a small snapshot of world state (your position, the time of day,
the nearest building, etc.) is sent to the **local bridge on your own machine**, which invokes
the Cursor Agent CLI. In other words, data only leaves the page when *you* start the bridge and
type a prompt, and it flows through software running locally. For the security model and how to
report an issue, see [SECURITY.md](../SECURITY.md).

**The AI console says "offline" / "Bridge offline" - what do I do?**
Start the bridge in a separate terminal with `npm run bridge`, and make sure the Cursor Agent
CLI is installed and you have run `agent login`. The console's status pill self-heals once the
bridge is reachable. Troubleshooting steps are in
[Getting Started](./GETTING_STARTED.md#troubleshooting).

---

## The world and gameplay

**How do I control the game?**
Backtick (`` ` ``) opens the AI console; `W A S D` move/drive, `Mouse` looks (click to lock),
`Shift` sprints/boosts, `Space` jumps/handbrakes, `F` enters/exits a vehicle, `C` toggles the
camera, `R` respawns or flips your car, and `Esc` frees the mouse. The complete table lives in
the [Gameplay Guide](./GAMEPLAY.md).

**How do the dinosaurs and AI NPCs work?**
There are 11 dinosaur species that wander or orbit the map; the tiny **Compsognathus** can be
squashed with a car for **$25 and a wanted star**. A capped pool of pedestrians and creatures
also run their own persistent AI "brains" that pick intents and speak in neon speech bubbles.
See [NPC Brains](./NPC_BRAINS.md) for the brain system and [AI Game Master](./AI_GAME_MASTER.md)
for spawning your own.

**Why is the city relatively small?**
It is bounded on purpose. A compact, procedurally generated city loads instantly, stays
**laptop-friendly**, and keeps draw calls low so the game runs smoothly even on the LOW preset.
You are encouraged to make it bigger - see below.

**The game runs slowly / how do I get more frames?**
Pick the **LOW** preset on the start screen, plug your laptop into power, and close other heavy
tabs. VICE also drops internal resolution automatically when the frame rate dips and restores it
when things recover. More tuning advice is in [Performance](./PERFORMANCE.md).

**Can I add my own cars, dinosaurs, buildings, or actions?**
Absolutely - that is half the fun. The codebase is plain ES modules with no build step, so the
loop is "edit a file, refresh the tab." See [Extending VICE](./EXTENDING.md) for how to add new
content and wire it in.

---

## Contributing and safety

**How do I report a bug or request a feature?**
Open an issue on the repository, or send a pull request. Please read
[CONTRIBUTING.md](../CONTRIBUTING.md) first for the workflow and conventions.

**Is it safe to run?**
The static game executes no model-authored code and is safe to host anywhere, including the live
demo. The AI Game Master's `run_code` action does run model-authored JavaScript in your tab, and
the bridge runs the `agent` CLI on your machine - so it is designed for **local single-player
use**: keep the bridge bound to `localhost`, never expose its port publicly, and only run
prompts you trust. The full security model and vulnerability-reporting process are in
[SECURITY.md](../SECURITY.md).

**Can I self-host or deploy my own copy?**
Yes. Because it is all static files, you can host VICE on GitHub Pages or any static host. Fork
the repository and update the repo URLs sprinkled through the docs to point at your fork. The base
game needs no server-side code at all.

---

## Still stuck?

- **[Getting Started](./GETTING_STARTED.md)** - install, run, and troubleshoot.
- **[Gameplay Guide](./GAMEPLAY.md)** - controls and mechanics.
- **[AI Game Master](./AI_GAME_MASTER.md)** - the live world editor.
- **[Project README](../README.md)** - the big-picture overview.
