# Contributing to ai-game-engine

Thanks for wanting to make the AI Game Master smarter (or the sunset city prettier 🌅). Contributions of every size are welcome — new AI actions and helper functions, NPC brain improvements, bug fixes, new vehicles, new dinosaurs, performance wins, docs, or just a great issue.

## Dev setup (there is no build step)

```bash
git clone https://github.com/sumitaich1998/ai-game-engine.git
cd ai-game-engine
python3 -m http.server 5173   # or: npm start
```

Open <http://localhost:5173>, edit a file in `src/`, **refresh the tab**. That's the entire loop — plain ES modules, Three.js from a CDN, no bundler, no `npm install` for the game itself.

To work on the AI Game Master, run the bridge in a second terminal:

```bash
npm run bridge   # needs the `agent` CLI installed + authenticated
```

## Project conventions

- **Plain ES modules.** Keep imports relative (`./foo.js`) and avoid adding a build step or framework.
- **No binary assets.** Everything is generated in-browser (canvas textures, procedural geometry, WebAudio). If you need an image, prefer SVG or procedural generation.
- **Performance first.** This must run on a laptop. Reuse geometries/materials, avoid per-frame allocations in hot loops, respect the quality presets in `game.js`, and don't add shadow casters lightly.
- **Keep the protocol in sync.** If you add or change an AI action, update [`AGENT_PROTOCOL.md`](AGENT_PROTOCOL.md) — it's the single source of truth for the console, bridge, and interpreter.
- **Small, focused PRs** are much easier to review and land.

## Submitting a change

1. Fork the repo and create a branch: `git checkout -b feat/amphibious-car`.
2. Make your change and test it in the browser (and with the bridge running if it touches the AI layer).
3. Keep commits clear and scoped.
4. Open a PR using the template, describe what you changed and how you tested it, and include a screenshot or GIF if it's visual.

## Good first issues

- Add a new drivable vehicle or a new dinosaur species.
- Add a new `helpers.*` builder/animator for the AI Game Master.
- Add a new procedural landmark to `landmarks.js`.
- Improve mobile/touch input or gamepad support.
- Profile and shave a few ms off a hot loop.

## Code of Conduct

By participating you agree to uphold our [Code of Conduct](CODE_OF_CONDUCT.md). Be kind.
