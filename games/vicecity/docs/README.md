# AI Game Engine — Documentation

Welcome to the full documentation for **ai-game-engine** — a live AI Game Master you can talk to while playing: plain-English prompts become live world mutations, and NPCs carry persistent AI brains. It ships inside **VICE**, a neon GTA-style open-world playground that runs entirely in your browser. Start with the main project [README](../README.md) for the elevator pitch, then dive into whichever guide fits what you're after.

---

## 🧠 The AI engine (start here)

| Guide | What's inside |
| --- | --- |
| [AI Game Master](./AI_GAME_MASTER.md) | Talk to the game: setup, the console, the end-to-end prompt → action pipeline, the full action catalogue, the `run_code` escape hatch + helper library, and a big prompt gallery. |
| [Intelligent NPCs](./NPC_BRAINS.md) | How each NPC gets its own persistent AI brain, the intent vocabulary, speech bubbles, and the FIFO budget. |
| [Agent Protocol](../AGENT_PROTOCOL.md) | The authoritative JSON contract shared by the console, bridge, and interpreter (the source of truth). |

## 🎮 For players

| Guide | What's inside |
| --- | --- |
| [Getting Started](./GETTING_STARTED.md) | Requirements, how to serve and run the game, the start screen + quality presets, enabling the AI bridge, and troubleshooting. |
| [Gameplay](./GAMEPLAY.md) | Full controls, on-foot & driving mechanics, the HUD/minimap, pickups, the 11 dinosaur species, and tips. |
| [FAQ](./FAQ.md) | Quick answers to the most common questions. |

## 🛠️ For developers

| Guide | What's inside |
| --- | --- |
| [Architecture](./ARCHITECTURE.md) | High-level system design: the module graph, the frame loop, and how the optional AI layer plugs in. |
| [Code Reference](./CODE_REFERENCE.md) | Per-module API reference for all ~23 source modules — exports, key methods, and wiring. |
| [World & Rendering](./WORLD_AND_RENDERING.md) | How the city, sky, ocean, lighting, and audio are generated in-browser (no asset files). |
| [Performance](./PERFORMANCE.md) | Quality presets, adaptive render-scale, and the perf patterns that keep it laptop-friendly. |
| [Extending VICE](./EXTENDING.md) | Modding recipes: add a vehicle, dinosaur, landmark, AI action, helper, or intelligent entity. |

## 📋 Project & community

| Doc | What's inside |
| --- | --- |
| [Contributing](../CONTRIBUTING.md) | Dev setup (there's no build step), conventions, and how to submit changes. |
| [Code of Conduct](../CODE_OF_CONDUCT.md) | Community expectations. |
| [Security](../SECURITY.md) | The security model of the AI Game Master and how to report a vulnerability. |
| [Changelog](../CHANGELOG.md) | Release history. |

---

## Suggested reading paths

- **"I want to make the game do wild things."** → [AI Game Master](./AI_GAME_MASTER.md) → [Intelligent NPCs](./NPC_BRAINS.md). *(This is the whole point — start here.)*
- **"I want to wire an LLM agent into my own game."** → [Agent Protocol](../AGENT_PROTOCOL.md) → [Architecture](./ARCHITECTURE.md) → [AI Game Master](./AI_GAME_MASTER.md).
- **"I just want to play."** → [Getting Started](./GETTING_STARTED.md) → [Gameplay](./GAMEPLAY.md).
- **"I want to understand the code."** → [Architecture](./ARCHITECTURE.md) → [Code Reference](./CODE_REFERENCE.md) → [World & Rendering](./WORLD_AND_RENDERING.md).
- **"I want to contribute or mod it."** → [Extending](./EXTENDING.md) → [Performance](./PERFORMANCE.md) → [Contributing](../CONTRIBUTING.md).

> Everything in VICE — every texture, sound, building, and dinosaur — is generated in-browser. There are no asset files to hunt for; the docs above explain how each system builds itself at runtime.
