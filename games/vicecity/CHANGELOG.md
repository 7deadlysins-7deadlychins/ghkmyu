# Changelog

All notable changes to **ai-game-engine** (and its VICE playground world) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> [!NOTE]
> Dates and version boundaries are **best-effort** for this initial public release —
> the pre-launch history was consolidated into the `1.0.0` entry below.

## [Unreleased]

## [1.0.0] - 2026-06-08

### Added

#### World
- Procedural Vice-City world: city grid, art-deco buildings, neon signage, palm-lined streets, a beach, an animated synth-wave ocean, and a pink→purple→orange sunset sky shader — all generated in-browser with no downloaded assets.

#### Vehicles & traffic
- Drivable convertibles, coupés, and motorcycles with arcade physics.
- Ambient traffic and patrolling helicopters that populate the city and skyline.

#### Player
- On-foot player character with switchable first-person and third-person cameras.

#### Dinosaurs
- 11 dinosaur species (ground and flying) roaming the map, shown as minimap blips.

#### UI & audio
- Pink-star pickups, a HUD, and a live minimap.
- WebAudio-synthesized engine sounds, music, and impacts (no audio files).

#### Performance
- LOW / MEDIUM / HIGH quality presets plus an adaptive render-scale that protects frame rate.

#### Live AI Game Master
- In-game console (open with `` ` ``) that pipes natural-language prompts through a local bridge to the Cursor `agent` CLI and applies the returned JSON actions live, no reload.
- `run_code` escape hatch lets the agent author arbitrary Three.js against a ~100-function `helpers` library (builders, queries, placement, animation, mutation).
- Parallel decomposition of large multi-part prompts.

#### Intelligent NPCs
- Per-NPC AI brains with persistent sessions, a FIFO concurrency cap (default 4), periodic intent selection, moods, and neon speech bubbles.

#### Repository
- MIT license, GitHub Actions CI that deploys the static game to GitHub Pages, and issue/PR templates.

[Unreleased]: https://github.com/sumitaich1998/ai-game-engine/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/sumitaich1998/ai-game-engine/releases/tag/v1.0.0
