# Getting Started with VICE

Welcome to **VICE** - a neon, sunset-forever, GTA Vice City-inspired open world that runs
entirely in your browser. This guide takes you from a fresh clone to cruising the city in
about two minutes, then covers the optional AI Game Master and a full troubleshooting list.

New here? Read this page first, then jump to the [Gameplay Guide](./GAMEPLAY.md) to learn the
controls, or the [FAQ](./FAQ.md) if you just have a quick question.

---

## Requirements

VICE has almost no dependencies on purpose - the whole world is generated in JavaScript, with
no 3D models, audio files, or asset downloads.

- **A modern Chromium-based browser** (Chrome, Edge, Brave, Arc, Opera) or any current browser
  with **WebGL2** support. Recent Firefox and Safari work too.
- **An internet connection on first load.** The game pulls Three.js (r160) from a CDN and a
  couple of Google Fonts. After the first load these are cached by your browser.
- **Node.js 18+** - *only* if you want to use `npm start` or run the AI Game Master bridge.
  You do **not** need Node just to play; any tiny static file server works.
- A keyboard and mouse. (Gamepad and touch controls are on the roadmap, not in yet.)

> [!TIP]
> If your machine is older or you are on battery, that is fine - start on the **LOW** preset
> (it is the default) and read [Performance](./PERFORMANCE.md) for tuning tips.

---

## Why you need a local server

VICE is built from native **ES modules** (`<script type="module">`). Browsers refuse to load
ES modules over the `file://` protocol for security reasons, so **double-clicking
`index.html` will not work** - you will get a blank screen and a CORS error in the console.

The fix is simple: serve the folder over `http://` with any static web server. You do not
need to build, bundle, or install anything heavy.

### Three ways to serve the folder

Clone the repo first, then pick **one** of the options below from inside the project folder:

```bash
git clone https://github.com/sumitaich1998/ai-game-engine.git
cd ai-game-engine
```

**Option 1 - Python 3 (simplest, no Node needed):**

```bash
python3 -m http.server 5173
```

**Option 2 - npm (uses npx serve under the hood, no install step):**

```bash
npm start
```

**Option 3 - any static server you already like:**

```bash
npx --yes serve@14 -l 5173 .
```

Then open your browser to:

```
http://localhost:5173
```

Any of these works the same way - they just hand the static files to your browser over HTTP.
If port `5173` is busy, pick another (for example `8000`) and open that instead.

---

## The start screen

After the loading bar finishes ("Pouring asphalt... Planting palm trees..."), you land on the
start screen. Here you do two things:

### 1. Pick a graphics quality

There are three presets. VICE defaults to **LOW** so it boots safely on any machine - bump it
up if your hardware can take it. The exact budgets each preset uses:

| Preset | Pixel ratio | Render scale | Shadows | Antialiasing | Pedestrians | Traffic | Dinos (ground / flying) | AI NPCs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **LOW** | 0.75 | 0.85 | off | off | 10 | 4 | 6 / 3 | up to 4 (2 active at start) |
| **MEDIUM** | 1.0 | 1.0 | on | off | 16 | 6 | 12 / 5 | up to 4 (3 active at start) |
| **HIGH** | 1.0 | 1.0 | on | on | 22 | 8 | 20 / 8 | up to 4 (4 active at start) |

A few extra details pulled from the same presets:

- **Star pickups** in the city: 8 (LOW), 12 (MEDIUM), 14 (HIGH).
- **Particle budget** (smoke, sparks, confetti, fireflies): 140 / 220 / 280.
- **Helicopters**: 1 on every preset.

No matter which preset you choose, an **adaptive render-scale** kicks in automatically: if your
frame rate drops below 30 FPS the game quietly lowers internal resolution, and it raises it
back once you are comfortably above 55 FPS. That means even LOW stays as sharp as your hardware
can manage.

### 2. Hit DRIVE INTO THE SUNSET

Click the big **DRIVE INTO THE SUNSET** button. The button changes to "BUILDING CITY..." for a
moment while the world is generated, then drops you into the city on foot near a parked car.

Click the screen once to lock the mouse and look around. Press **F** near a car to get in.
That is it - you are playing. For the full control list, see the [Gameplay Guide](./GAMEPLAY.md).

---

## Optional: the AI Game Master

This is the part people do not believe until they see it. Press the **backtick** key
(`` ` ``, top-left of most keyboards, above Tab) in-game to open a prompt console, type a
request in plain English, and the world rewrites itself live - no reload:

```
spawn 10 women in pink and make them dance
turn the nearest building emerald and put a Taj Mahal next to it
teleport me to that rooftop
make all the cars float, then drop a rainbow road from the sky
```

The core game works without any of this. The AI Game Master is an **optional local layer** that
needs a small bridge process running on your own machine.

### Turning it on

1. Make sure you have the [Cursor Agent CLI](https://cursor.com/) installed and signed in
   (`agent login`).
2. In a second terminal, from the project folder, start the bridge:

```bash
npm run bridge
```

This launches a local HTTP bridge on port `5174`. Keep your static server (port `5173`)
running too - you now have two processes: one serving the game, one bridging prompts to the
agent. Press backtick in-game and the console's status pill should read **online**.

For the full setup, the JSON action contract, what the agent can and cannot do, and how to
extend it, read the dedicated guide:

> See **[AI Game Master](./AI_GAME_MASTER.md)** for the deep dive, and
> **[AGENT_PROTOCOL.md](../AGENT_PROTOCOL.md)** for the exact request/response contract.

---

## Stopping the game and shutting down

- **Pause looking around / free the cursor:** press **Esc** to release the mouse pointer lock.
- **Stop playing:** just close the browser tab. There is no save state yet, so nothing needs to
  be written to disk (persistent saves are on the roadmap).
- **Shut down the server:** go back to the terminal running your static server and press
  **Ctrl+C**. If you started the AI bridge, press **Ctrl+C** in that terminal too.

---

## Troubleshooting

### Black screen / nothing loads

- You almost certainly opened the file directly. Make sure the address bar says
  `http://localhost:5173`, **not** `file:///.../index.html`. ES modules will not load over
  `file://`. Start a server (see above) and reload.
- Open your browser's developer console (F12) and look for errors. VICE also shows a small
  on-screen error overlay in the corner if something throws during boot.
- Confirm your browser supports **WebGL2** (visit `chrome://gpu` or a "WebGL report" page).

### CORS or `file://` errors in the console

- Same cause as the black screen: you are not serving over HTTP. Use one of the three server
  options above and open `http://localhost:5173`.

### Low frame rate / stuttering

- Restart and pick the **LOW** preset on the start screen.
- Plug your laptop into power (battery saver throttles the GPU hard) and close other heavy
  tabs or apps.
- The adaptive render-scale will also kick in on its own, but starting LOW gives it the most
  headroom. More tuning advice lives in [Performance](./PERFORMANCE.md).

### No sound

- Browsers block audio until you interact with the page. VICE starts its synthesized music and
  engine sounds the moment you click **DRIVE INTO THE SUNSET**, so if it is silent, click the
  game canvas once. Also check your tab is not muted.
- Audio is intentionally paused when you switch to another tab; click back in to resume.

### The mouse will not lock / a "pointer lock" prompt appears

- Click anywhere on the game canvas to grant pointer lock - this is how you look around.
- Press **Esc** at any time to release it. Some browsers show a one-time permission banner the
  first time; accept it and click the canvas again.

### "Bridge offline" in the AI console

- The AI Game Master console shows **offline** (and submitting a prompt returns
  "Bridge offline - start it with `npm run bridge`") when it cannot reach the bridge.
- Start the bridge in a separate terminal with `npm run bridge`, confirm it is listening on
  port `5174`, and make sure the [Cursor Agent CLI](https://cursor.com/) is installed and you
  have run `agent login`. The status pill self-heals once the bridge is reachable.
- Remember: this only affects the AI Game Master. The rest of the game plays fine without it.

---

## Where to next

- **[Gameplay Guide](./GAMEPLAY.md)** - controls, driving, the HUD, dinosaurs, and tips.
- **[FAQ](./FAQ.md)** - quick answers to common questions.
- **[AI Game Master](./AI_GAME_MASTER.md)** - bend the world to your will.
- **[Performance](./PERFORMANCE.md)** - squeeze out more frames.
- **[Project README](../README.md)** - the big-picture overview.

Cruise into the sunset. See you in the city.
