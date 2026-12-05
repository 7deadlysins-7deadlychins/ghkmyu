/**
 * pickups.js - Collectible star pickups.
 *
 * Scatters spinning, bobbing neon stars on block sidewalks (shared star/halo
 * geometry and materials). Per-frame it culls by distance, billboards the halo
 * toward the player, detects collection, and reports collected stars so the
 * game can award cash and trigger a respawn wave.
 */
import * as THREE from "three";
import { CITY } from "./world.js";
import { makeRng, TAU } from "./utils.js";

// Builds a flat 5-pointed star centred on the origin in the XY plane.
function buildStarShape(outer = 0.8, inner = 0.34, points = 5) {
  const shape = new THREE.Shape();
  const step = Math.PI / points;
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = i * step - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

// Distance thresholds (squared, in metres²) used by update().
// Beyond ACTIVE we skip bob/spin/collection. Beyond VISIBLE we hide entirely.
const PICKUP_ACTIVE_RANGE_SQ = 60 * 60;
const PICKUP_VISIBLE_RANGE_SQ = 120 * 120;

export class PickupSystem {
  constructor(scene, layout, { count = 35, seed = 7777 } = {}) {
    this.scene = scene;
    this.layout = layout;
    this.count = count;
    this.seed = seed;
    this.time = 0;
    this._respawnIndex = 0;

    this.group = new THREE.Group();
    this.group.name = "pickups";
    scene.add(this.group);

    // ---- Shared geometries / materials (one of each, referenced by every pickup) ----
    const starShape = buildStarShape();
    this._starGeo = new THREE.ExtrudeGeometry(starShape, {
      depth: 0.08,
      bevelEnabled: false,
      curveSegments: 4,
      steps: 1,
    });
    // Recentre along extrude axis so the star spins symmetrically around Y.
    this._starGeo.translate(0, 0, -0.04);

    this._starMat = new THREE.MeshStandardMaterial({
      color: 0xff3ea5,
      emissive: 0xff3ea5,
      emissiveIntensity: 0.9,
      metalness: 0.4,
      roughness: 0.3,
    });

    this._haloGeo = new THREE.PlaneGeometry(2.5, 2.5);
    this._haloMat = new THREE.MeshBasicMaterial({
      color: 0xff3ea5,
      transparent: true,
      opacity: 0.25,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    this.pickups = [];
    for (let i = 0; i < count; i++) {
      this.pickups.push(this._makePickup());
    }
    this._placeAll(this.seed);
  }

  // Build one pickup. The group anchor sits at ground level (y=0).
  // Children: [0] halo (bobs, billboards toward player), [1] star (bobs + spins).
  _makePickup() {
    const g = new THREE.Group();

    const halo = new THREE.Mesh(this._haloGeo, this._haloMat);
    halo.name = "halo";
    halo.position.y = 1.5;
    halo.renderOrder = 1;
    halo.castShadow = false;
    halo.receiveShadow = false;
    g.add(halo);

    const star = new THREE.Mesh(this._starGeo, this._starMat);
    star.name = "star";
    star.position.y = 1.5;
    star.castShadow = false;
    star.receiveShadow = false;
    g.add(star);

    this.group.add(g);

    return {
      value: 100,
      position: new THREE.Vector3(),
      mesh: g,
      collected: false,
      baseY: 1.5,
      spinSpeed: 1.5,
      bobPhase: 0,
    };
  }

  _placeAll(seed) {
    const rng = makeRng(seed);

    // Exclude blocks that hug the beach so pickups never spawn on sand.
    const valid = this.layout.blocks.filter(
      (b) => b.cz + CITY.blockSize / 2 < CITY.beachStart - 5
    );
    if (valid.length === 0) return;

    const half = CITY.blockSize / 2;
    const sidewalkMid = 1.1;
    const span = CITY.blockSize * 0.8;

    for (const p of this.pickups) {
      const block = valid[Math.floor(rng() * valid.length)];
      const side = Math.floor(rng() * 4);
      const t = (rng() - 0.5) * span;

      let x = 0;
      let z = 0;
      if (side === 0) {
        x = block.cx + t;
        z = block.cz - half - sidewalkMid;
      } else if (side === 1) {
        x = block.cx + t;
        z = block.cz + half + sidewalkMid;
      } else if (side === 2) {
        x = block.cx + half + sidewalkMid;
        z = block.cz + t;
      } else {
        x = block.cx - half - sidewalkMid;
        z = block.cz + t;
      }

      p.baseY = 1.5;
      p.bobPhase = rng() * TAU;
      p.spinSpeed = 1.2 + rng() * 0.6;
      p.collected = false;
      p.mesh.visible = true;
      p.mesh.position.set(x, 0, z);
      p.position.set(x, p.baseY, z);
    }
  }

  remaining() {
    let n = 0;
    for (const p of this.pickups) if (!p.collected) n++;
    return n;
  }

  respawn() {
    this._respawnIndex++;
    // Advance the seed so successive respawns feel fresh while remaining
    // deterministic for the same constructor seed + respawn index.
    this._placeAll((this.seed + this._respawnIndex * 9973) >>> 0);
  }

  update(dt, playerPos) {
    this.time += dt;
    const newlyCollected = [];
    const radius2 = 2.0 * 2.0;

    const hasPlayer = !!playerPos;
    const px = hasPlayer ? playerPos.x : 0;
    const py = hasPlayer ? playerPos.y : 0;
    const pz = hasPlayer ? playerPos.z : 0;

    for (const p of this.pickups) {
      if (p.collected) continue;

      const mesh = p.mesh;
      const mx = mesh.position.x;
      const mz = mesh.position.z;

      // ---- Distance culling (planar XZ distance to player) ----
      if (hasPlayer) {
        const dxPlanar = px - mx;
        const dzPlanar = pz - mz;
        const planar2 = dxPlanar * dxPlanar + dzPlanar * dzPlanar;

        if (planar2 > PICKUP_VISIBLE_RANGE_SQ) {
          if (mesh.visible) mesh.visible = false;
          continue;
        }
        if (!mesh.visible) mesh.visible = true;
        if (planar2 > PICKUP_ACTIVE_RANGE_SQ) {
          // Visible but far: skip bob/spin/lookAt/collection. Saves work.
          continue;
        }
      }

      // ---- Animate (only for nearby pickups, or all when no player) ----
      const halo = mesh.children[0];
      const star = mesh.children[1];

      const bob = Math.sin(this.time * 2.0 + p.bobPhase) * 0.2;
      const starY = p.baseY + bob;
      halo.position.y = starY;
      star.position.y = starY;
      p.position.set(mx, starY, mz);

      star.rotation.y += p.spinSpeed * dt;

      if (hasPlayer) {
        halo.lookAt(playerPos);

        const dx = px - p.position.x;
        const dy = py - p.position.y;
        const dz = pz - p.position.z;
        if (dx * dx + dy * dy + dz * dz <= radius2) {
          p.collected = true;
          mesh.visible = false;
          newlyCollected.push({
            value: p.value,
            position: p.position.clone(),
          });
        }
      }
    }

    return newlyCollected;
  }

  dispose() {
    for (const p of this.pickups) {
      if (p.mesh && p.mesh.parent) p.mesh.parent.remove(p.mesh);
    }
    this.pickups.length = 0;
    if (this.group && this.group.parent) this.group.parent.remove(this.group);
    this._starGeo.dispose();
    this._starMat.dispose();
    this._haloGeo.dispose();
    this._haloMat.dispose();
  }
}
