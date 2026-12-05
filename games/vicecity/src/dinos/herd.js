/**
 * herd.js - Dinosaur herd manager.
 *
 * DinoHerd spawns a weighted mix of ground and flying dinosaurs across the
 * playable map (avoiding the ocean and the player's spawn), delegating model
 * construction to the ground_large / ground_misc / flying modules. Ticks every
 * dino each frame and provides minimap blips plus squash-on-run-over for the
 * tiny Compsognathus.
 */
import {
  KINDS as LARGE_KINDS,
  createDino as createLargeDino,
} from "./ground_large.js";
import {
  KINDS as MISC_KINDS,
  createDino as createMiscDino,
} from "./ground_misc.js";
import { createFlyingDino } from "./flying.js";
import { CITY } from "../world.js";
import { makeRng, rand } from "../utils.js";

// Weighted spawn table: tiny/fast species are most common, T-Rex is rare and special.
const GROUND_WEIGHTS = [
  ["compsognathus", 7],
  ["raptor", 5],
  ["parasaurolophus", 3],
  ["stegosaurus", 3],
  ["triceratops", 3],
  ["ankylosaurus", 2],
  ["brachiosaurus", 2],
  ["trex", 1],
];
const FLYING_WEIGHTS = [
  ["pteranodon", 5],
  ["microraptor", 4],
  ["quetzalcoatlus", 1],
];

function weightedPick(table, rng) {
  let total = 0;
  for (const [, w] of table) total += w;
  let r = rng() * total;
  for (const [name, w] of table) {
    if ((r -= w) <= 0) return name;
  }
  return table[0][0];
}

function isLargeKind(kind) {
  return LARGE_KINDS.includes(kind);
}
function isMiscKind(kind) {
  return MISC_KINDS.includes(kind);
}

export class DinoHerd {
  constructor(
    scene,
    layout,
    { ground = 6, flying = 3, seed = 4242, playerSpawn = null } = {}
  ) {
    this.scene = scene;
    this.layout = layout;
    this.dinos = [];        // all ground dinos
    this.fliers = [];       // all flying dinos
    const rng = makeRng(seed);

    // ----- Ground dinos -----
    const minDistFromSpawn = 35;
    const px = playerSpawn?.x ?? 0;
    const pz = playerSpawn?.z ?? 0;

    let placed = 0;
    let attempts = 0;
    while (placed < ground && attempts < ground * 8) {
      attempts++;
      // Random world position in playable area (skip ocean).
      const x = rand(-CITY.worldHalf + 4, CITY.worldHalf - 4);
      const z = rand(-CITY.worldHalf + 4, CITY.beachStart - 3);
      if (Math.hypot(x - px, z - pz) < minDistFromSpawn) continue;

      const kind = weightedPick(GROUND_WEIGHTS, rng);
      const scale =
        kind === "compsognathus"
          ? 0.7 + rng() * 0.4
          : kind === "trex" || kind === "brachiosaurus"
          ? 0.9 + rng() * 0.25
          : 0.85 + rng() * 0.3;

      let dino;
      if (isLargeKind(kind)) {
        dino = createLargeDino(scene, kind, {
          x,
          z,
          heading: rng() * Math.PI * 2,
          scale,
          wanderRadius: kind === "brachiosaurus" ? 35 : 60,
        });
      } else if (isMiscKind(kind)) {
        dino = createMiscDino(scene, kind, {
          x,
          z,
          heading: rng() * Math.PI * 2,
          scale,
          wanderRadius: kind === "compsognathus" ? 30 : 55,
        });
      } else {
        continue; // shouldn't happen
      }
      this.dinos.push(dino);
      placed++;
    }

    // ----- Flying dinos -----
    for (let i = 0; i < flying; i++) {
      const kind = weightedPick(FLYING_WEIGHTS, rng);
      const isHuge = kind === "quetzalcoatlus";
      const isTiny = kind === "microraptor";

      const altitude = isTiny
        ? rand(20, 35)
        : isHuge
        ? rand(80, 120)
        : rand(50, 90);
      const radius = isTiny
        ? rand(40, 90)
        : isHuge
        ? rand(180, 260)
        : rand(110, 200);
      const speed = isTiny
        ? rand(18, 26)
        : isHuge
        ? rand(10, 14)
        : rand(15, 20);
      const scale =
        isHuge ? 1.1 + rng() * 0.25 : isTiny ? 0.9 + rng() * 0.3 : 0.9 + rng() * 0.3;

      const flier = createFlyingDino(scene, kind, {
        centerX: rand(-CITY.worldHalf * 0.6, CITY.worldHalf * 0.6),
        centerZ: rand(-CITY.worldHalf * 0.6, CITY.beachStart - 40),
        altitude,
        radius,
        speed,
        startAngle: rng() * Math.PI * 2,
        scale,
      });
      this.fliers.push(flier);
    }
  }

  // Called once per frame from game.js. Passes the player's world position so
  // each dino can distance-cull its animation.
  update(dt, playerPos) {
    for (const d of this.dinos) d.update(dt, playerPos);
    for (const f of this.fliers) f.update(dt, playerPos);
  }

  // Convenience: stomp on the closest tiny dino when a vehicle hits it.
  squashNear(pos, radius = 1.5) {
    let count = 0;
    const r2 = radius * radius;
    for (let i = this.dinos.length - 1; i >= 0; i--) {
      const d = this.dinos[i];
      if (d.kind !== "compsognathus") continue; // only the chicken-sized ones
      const dx = d.position.x - pos.x;
      const dz = d.position.z - pos.z;
      if (dx * dx + dz * dz <= r2) {
        d.dispose();
        this.dinos.splice(i, 1);
        count++;
      }
    }
    return count;
  }

  // For HUD/minimap: return positions + kinds for rendering blips.
  forEachBlip(cb) {
    for (const d of this.dinos) cb(d.position.x, d.position.z, d.kind, false);
    for (const f of this.fliers) cb(f.position.x, f.position.z, f.kind, true);
  }

  count() {
    return this.dinos.length + this.fliers.length;
  }

  dispose() {
    for (const d of this.dinos) d.dispose();
    for (const f of this.fliers) f.dispose();
    this.dinos.length = 0;
    this.fliers.length = 0;
  }
}
