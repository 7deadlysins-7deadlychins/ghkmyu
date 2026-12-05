



# AI Game Engine

### **Talk to your game. It obeys.**

The world's most fun way to learn what an LLM agent can do: an open world where you **type plain English while playing** — and the game rewrites itself, live, with no reload.

[Live Demo](https://sumitaich1998.github.io/ai-game-engine/)
 
[License: MIT](LICENSE)

AI Game Master
Persistent AI NPCs
Three.js
Build
[Stars](https://github.com/sumitaich1998/ai-game-engine/stargazers)



---

Press ``` mid-game and just… say things:

```text
> spawn a T-Rex behind me and make it chase me
> turn the nearest building emerald, then drop a Taj Mahal next to it
> make all the cars float and rain confetti on the city
> build a giant glowing heart in front of me
> give the lion a brain — let it decide what to do
```

Every prompt is parsed by an Opus-class agent into **strict JSON actions** and applied to the running Three.js scene in seconds. Things you spawn can be **animated** ("make them dance"), **found again later** ("delete the aliens"), or **given a persistent mind of their own**.

> [!TIP]
> This isn't a tech demo of canned commands. There's a `run_code` escape hatch where the agent writes arbitrary Three.js against a ~100-function helper library — so requests nobody hard-coded ("*drop a rainbow road from the sky*") still work.

## 🧠 What's actually in the engine

Three systems, all open source, all readable in an afternoon:

1. **The AI Game Master pipeline** — in-game console → local bridge → [Cursor Agent CLI](https://cursor.com/) (Opus-class reasoning, JSON-only output) → an `ActionInterpreter` that applies a typed action catalogue to the live game. The whole contract lives in one file: `[AGENT_PROTOCOL.md](AGENT_PROTOCOL.md)`.
2. **The universal escape hatch** — `run_code`: model-authored JavaScript executed with `(game, THREE, helpers)` in scope. The `helpers` library covers builders, queries, placement, color, particles, world mutation, an **animator system** (spin / bob / wander / orbit / chase…), and **tagging** so later prompts can find earlier spawns.
3. **Persistent AI NPCs** — every intelligent NPC owns its **own resumable agent session** (`--resume <sessionId>`). Brains decide intents (*wander, follow, flee, dance, observe, chase…*), speak in mood-tinted bubbles, and remember their life so far. A strict FIFO budget (4 brains) keeps your laptop cool.

And because the engine needed somewhere to flex: it ships inside **VICE**, a complete neon GTA-style open world — procedurally generated city, drivable cars and motorcycles, 11 dinosaur species, synthwave ocean, sunset forever. [More on the playground below.](#-the-playground-vice)

## 🚀 60-second start

```bash
git clone https://github.com/sumitaich1998/ai-game-engine.git
cd ai-game-engine

# Terminal 1 — the game (any static server works)
python3 -m http.server 5173

# Terminal 2 — the AI brain (requires the Cursor Agent CLI: `agent login`)
npm run bridge
```

Open **[http://localhost:5173](http://localhost:5173)**, click **DRIVE INTO THE SUNSET**, press ``` and type your first command.

> 🌐 No setup? [Play the live demo](https://sumitaich1998.github.io/ai-game-engine/) — the world runs anywhere; the AI Game Master needs the local bridge (it's your machine, your agent, your prompts — see [Security](#-security-model)).

## ⚙️ How it works

```
 Browser (Three.js, no build)                         Local bridge            Cursor Agent CLI
┌───────────────────────────────┐   POST /prompt    ┌──────────────┐  agent  ┌────────────────┐
│  AI console  ──prompt JSON──▶  │ ────────────────▶ │              │ ──────▶ │  Opus-class    │
│       ▲                        │   {actions:[…]}   │ server/      │         │  reasoning     │
│       │   apply()              │ ◀──────────────── │ bridge.mjs   │ ◀────── │  → JSON only   │
│  ActionInterpreter ──▶ Game    │                   │              │         └────────────────┘
│  BrainSystem ──POST /brain──▶  │ ────────────────▶ │ (per-NPC     │
│       ◀── intent + sessionId ──│ ◀──────────────── │  --resume)   │
└───────────────────────────────┘                   └──────────────┘
```

- **Typed actions** for the common stuff — spawn pedestrians/vehicles/dinosaurs, recolor buildings/sky/ocean, teleport, set time, fog, cash, wanted level, confetti…
- `**spawn_landmark`** — 10 procedural icons (Taj Mahal, Eiffel Tower, Statue of Liberty, Pyramid, Stonehenge, Big Ben…) built from primitives at runtime.
- `**run_code**` — for everything else. The system prompt teaches the agent positioning rules, a self-check list, and known failure modes, so generated code actually *appears on screen* instead of spawning underground.
- **Multi-part prompts** fan out through the agent's parallel subagents and come back as one merged action list.
- Every action result (✓/✗, errors, "added 14 meshes") is shown in the console transcript — the agent's work is **inspectable**, not magic.

Deep dives: [AI Game Master guide](docs/AI_GAME_MASTER.md) · [NPC brains](docs/NPC_BRAINS.md) · [Architecture](docs/ARCHITECTURE.md) · [the JSON protocol](AGENT_PROTOCOL.md).

## 🤝 NPCs that actually live here

Mark *anything* intelligent — a pedestrian, a lion you just spawned, a ghost — and it gets:

- its **own persistent agent session** that remembers every prior decision,
- an intent loop every ~20s (*wander → observe → dance → follow you → flee…*),
- **speech bubbles** with mood-tinted borders ("Where am I? Help me find the marina."),
- automatic FIFO eviction when the 4-brain budget fills (oldest brain retires; spawned creatures despawn, borrowed pedestrians just go back to scripted wandering).

```text
> spawn 3 alien tourists with different personalities around me
> give the lion a brain — make it majestic and hungry
> make everyone afraid of me
```

## 🌆 The playground: VICE

The engine ships inside a complete, surprisingly charming open world — **every texture, sound, building, and dinosaur generated in-browser** (~300 KB of JS, zero asset files):

- 🏙️ Procedural art-deco city: pastel towers, neon signs, palms, a beach, an animated synthwave ocean under a permanent sunset.
- 🚗 Arcade driving — convertibles, coupés, motorcycles (`F` to hop in), ambient traffic, helicopter patrols.
- 🦕 **11 dinosaur species** wandering and flying around the map. Yes, you can drive over the chicken-sized one for $25 and a wanted star.
- 🎮 HUD, minimap with dino blips, pickups, day-night clock, synthesized engine audio and retro music — no audio files.
- 🎚️ LOW / MED / HIGH presets + adaptive resolution. Defaults to LOW so it boots safely on any laptop.


| Key             | Action               | Key | Action               |
| --------------- | -------------------- | --- | -------------------- |
| `W` `A` `S` `D` | Move / Drive         | `F` | Enter / Exit vehicle |
| `Mouse`         | Look (click to lock) | `C` | 1st / 3rd person     |
| `Shift`         | Sprint / Boost       | `R` | Respawn / Flip car   |
| `Space`         | Jump / Handbrake     | ``` | **AI Game Master**   |


Full player guide: [Getting Started](docs/GETTING_STARTED.md) · [Gameplay](docs/GAMEPLAY.md) · [FAQ](docs/FAQ.md)

## 📚 Documentation

`**[docs/](docs/README.md)`** — ~4,400 lines across 10 guides:

- **The AI engine** — [AI Game Master](docs/AI_GAME_MASTER.md) · [Intelligent NPCs](docs/NPC_BRAINS.md) · [Agent Protocol](AGENT_PROTOCOL.md) *(the source of truth)*
- **The internals** — [Architecture](docs/ARCHITECTURE.md) · [Code Reference](docs/CODE_REFERENCE.md) · [World & Rendering](docs/WORLD_AND_RENDERING.md) · [Performance](docs/PERFORMANCE.md)
- **Players & modders** — [Getting Started](docs/GETTING_STARTED.md) · [Gameplay](docs/GAMEPLAY.md) · [FAQ](docs/FAQ.md) · [Extending](docs/EXTENDING.md)

## 🔒 Security model

The `run_code` action executes model-authored JavaScript **in your own browser tab**, and the bridge runs the `agent` CLI **on your own machine**. This is by design for local single-player use: the bridge binds to `localhost` — never expose its port publicly, and only run it with prompts you trust. The static game without the bridge executes no model code and is safe to host anywhere (that's what the live demo is). Details: [SECURITY.md](SECURITY.md).

## 🛣️ Roadmap

- [ ] **Swappable LLM backends** for the bridge (bring your own agent CLI / API)
- [ ] Agent-authored **missions & objectives**
- [ ] NPC brains that talk to *each other*
- [ ] Persistent world state (localStorage)
- [ ] Gamepad + mobile/touch controls
- [ ] More playground content (boats, planes, weather)

Have an idea? [Open an issue](https://github.com/sumitaich1998/ai-game-engine/issues/new/choose) or send a PR.

## 🤝 Contributing

Very welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Plain ES modules, no build step: edit a file, refresh the tab. Adding a new AI action is a ~20-line recipe ([Extending guide](docs/EXTENDING.md)). Release history: [CHANGELOG](CHANGELOG.md).

## 📜 License

[MIT](LICENSE) — do whatever you want, just keep the notice. Built with [Three.js](https://threejs.org/).

---



**If watching a game obey your words made you smile, drop a ⭐ — it genuinely helps.**

Type it. Play it. 🌅

