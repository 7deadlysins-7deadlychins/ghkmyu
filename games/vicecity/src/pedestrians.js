/**
 * pedestrians.js - Sidewalk pedestrian crowd.
 *
 * Spawns low-poly humanoids that wander block sidewalks via waypoints, using
 * shared geometry/material pools and distance-based animation, visibility, and
 * recycling to stay cheap. PedestrianCrowd manages placement, run-over
 * despawn, and skips peds the AI brain system has taken over (brainOverride).
 */
import * as THREE from "three";
import { CITY } from "./world.js";
import { clamp, damp, dampAngle, pick, rand, randInt, TAU } from "./utils.js";

// ---------- Style palette (Vice City 80s tropical) ----------
const SHIRT_COLORS = [
  0xff85b6, // pink
  0xa3e5ff, // baby blue
  0xfff2c2, // cream
  0xb8f0d0, // mint
  0xffd28a, // peach
  0xc9aaff, // lavender
  0xffffff, // white
];

const SHORTS_COLORS = [
  0x20e9ff, // cyan
  0x4ecdc4, // teal
  0xff5fa2, // hot pink
  0xffffff, // white
  0xfff2c2, // cream
];

const SKIN_COLORS = [0xf0c79a, 0xc89a72, 0x8a5a3c, 0x3a2418];

const HAIR_COLORS = [
  0x191519, // black
  0x4a2c1a, // dark brown
  0x8b5a2b, // brown
  0xc4a060, // dirty blonde
  0xe8d199, // blonde
  0xff3ea5, // wild hot pink (it's the 80s)
];

// ---------- Tunables ----------
const WALK_SPEED = 1.4;          // m/s baseline
const ARRIVE_DIST = 0.6;         // m at which a waypoint is considered reached
const TURN_LAMBDA = 8;           // body turn rate
const SPEED_LAMBDA = 4;          // throttle ramp
const RECYCLE_DIST = 220;        // beyond this from player, recycle
const RESPAWN_MIN_DIST = 55;     // never re-pop closer than this to player
const RESPAWN_MAX_DIST = 120;    // try to respawn within this band around player
// Beyond ANIM_DIST we skip per-ped animation/walking (still rendered if close enough).
const ANIM_DIST = 80;
// Beyond VISIBLE_DIST we set group.visible=false; render cost drops to ~0.
const VISIBLE_DIST = 180;
// Hard cap regardless of what the caller passes in.
const MAX_PEDS = 20;

// Sidewalk geometry (mirrors world.js where sidewalkW = 2.2)
const SIDEWALK_W = 2.2;
const SIDEWALK_OFFSET = CITY.blockSize / 2 + SIDEWALK_W * 0.5; // middle of the ring
const EDGE_HALF = (CITY.blockSize / 2) * 0.85;                  // usable extent along an edge
const BEACH_GUARD = 5;                                          // keep z this far inside beach line

// ---------- Shared resources (one pool reused by all pedestrians) ----------
let _shared = null;

function getShared() {
  if (_shared) return _shared;

  // Very low-poly: pedestrians are small on-screen and there are at most ~20 of them.
  // Halving capsule cap segments and dropping head/hair sphere segments cuts vertex
  // count roughly 3-4x with negligible silhouette impact.
  const bodyGeo = new THREE.CapsuleGeometry(0.22, 0.55, 2, 6);
  const headGeo = new THREE.SphereGeometry(0.2, 8, 6);
  // Hair stays a half-sphere; only the segment counts shrink.
  const hairGeo = new THREE.SphereGeometry(0.23, 8, 6, 0, TAU, 0, Math.PI / 2);
  const legGeo = new THREE.CapsuleGeometry(0.1, 0.5, 2, 5);
  const armGeo = new THREE.CapsuleGeometry(0.08, 0.42, 2, 5);

  // One Lambert material per unique color, referenced by many meshes. Lambert is
  // far cheaper than Standard (no PBR rough/metal/IBL) and looks identical on flat
  // pastels viewed at distance.
  const materialsByColor = new Map();
  const mat = (hex) => {
    let m = materialsByColor.get(hex);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color: hex });
      materialsByColor.set(hex, m);
    }
    return m;
  };

  const shirts = SHIRT_COLORS.map(mat);
  const shorts = SHORTS_COLORS.map(mat);
  const skins = SKIN_COLORS.map(mat);
  const hairs = HAIR_COLORS.map(mat);

  _shared = {
    bodyGeo, headGeo, hairGeo, legGeo, armGeo,
    shirts, shorts, skins, hairs,
    materialsByColor,
  };
  return _shared;
}

function disposeShared() {
  if (!_shared) return;
  _shared.bodyGeo.dispose();
  _shared.headGeo.dispose();
  _shared.hairGeo.dispose();
  _shared.legGeo.dispose();
  _shared.armGeo.dispose();
  for (const m of _shared.materialsByColor.values()) m.dispose();
  _shared = null;
}

// ---------- Pedestrian ----------
export class Pedestrian {
  constructor(scene) {
    this.scene = scene;
    this.position = new THREE.Vector3(0, 0, 0);
    this.heading = 0;            // yaw radians; fwd = (sin h, 0, cos h)
    this.target = null;          // { x, z } | null
    this.speed = 0;              // current scalar walking speed
    this.maxSpeed = WALK_SPEED * (0.8 + Math.random() * 0.5); // small per-ped variance
    this._phase = Math.random() * TAU;

    this.group = this._buildMesh();
    scene.add(this.group);
  }

  _buildMesh() {
    const s = getShared();
    const g = new THREE.Group();

    const shirtMat = pick(s.shirts);
    const shortsMat = pick(s.shorts);
    const skinMat = pick(s.skins);
    const hairMat = pick(s.hairs);

    // Shadows are disabled wholesale on pedestrians: ~7 meshes x 20 peds in the
    // shadow pass was the dominant per-frame cost on integrated GPUs.
    const body = new THREE.Mesh(s.bodyGeo, shirtMat);
    body.position.y = 1.05;
    body.castShadow = false;
    g.add(body);

    const head = new THREE.Mesh(s.headGeo, skinMat);
    head.position.y = 1.7;
    head.castShadow = false;
    g.add(head);

    // Hair cap (most peds have hair; some bald for variety)
    if (Math.random() > 0.12) {
      const hair = new THREE.Mesh(s.hairGeo, hairMat);
      hair.position.y = 1.72;
      hair.castShadow = false;
      g.add(hair);
    }

    const lLeg = new THREE.Mesh(s.legGeo, shortsMat);
    lLeg.position.set(-0.1, 0.35, 0);
    lLeg.castShadow = false;
    g.add(lLeg);
    const rLeg = new THREE.Mesh(s.legGeo, shortsMat);
    rLeg.position.set(0.1, 0.35, 0);
    rLeg.castShadow = false;
    g.add(rLeg);
    this.legs = [lLeg, rLeg];

    const lArm = new THREE.Mesh(s.armGeo, skinMat);
    lArm.position.set(-0.3, 1.1, 0);
    lArm.castShadow = false;
    g.add(lArm);
    const rArm = new THREE.Mesh(s.armGeo, skinMat);
    rArm.position.set(0.3, 1.1, 0);
    rArm.castShadow = false;
    g.add(rArm);
    this.arms = [lArm, rArm];

    return g;
  }

  setWaypoint(x, z) {
    this.target = { x, z };
  }

  update(dt) {
    if (this.target) {
      const dx = this.target.x - this.position.x;
      const dz = this.target.z - this.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist < ARRIVE_DIST) {
        // Pick a nearby waypoint and keep walking
        const ang = Math.random() * TAU;
        const r = rand(4, 14);
        let nx = this.position.x + Math.cos(ang) * r;
        let nz = this.position.z + Math.sin(ang) * r;
        if (nz >= CITY.beachStart - BEACH_GUARD) nz = CITY.beachStart - BEACH_GUARD - 2;
        this.target = { x: nx, z: nz };
      } else {
        const invDist = 1 / dist;
        const desiredHeading = Math.atan2(dx * invDist, dz * invDist);
        this.heading = dampAngle(this.heading, desiredHeading, TURN_LAMBDA, dt);
        this.speed = damp(this.speed, this.maxSpeed, SPEED_LAMBDA, dt);

        // Walk along current facing direction so turning looks natural (no moonwalk)
        const fx = Math.sin(this.heading);
        const fz = Math.cos(this.heading);
        this.position.x += fx * this.speed * dt;
        this.position.z += fz * this.speed * dt;

        // Hard guard: never wander into the ocean
        if (this.position.z >= CITY.beachStart - BEACH_GUARD) {
          this.position.z = CITY.beachStart - BEACH_GUARD - 0.5;
          this.target = null; // force a fresh waypoint next frame via the no-target branch below
        }
      }
    }

    if (!this.target) {
      // Idle: bleed speed and pick a target nearby on next frames via setWaypoint or via update
      this.speed = damp(this.speed, 0, SPEED_LAMBDA, dt);
      // Self-heal: pick something to walk to so we don't stand frozen forever
      const ang = Math.random() * TAU;
      const r = rand(6, 12);
      let nx = this.position.x + Math.cos(ang) * r;
      let nz = this.position.z + Math.sin(ang) * r;
      if (nz >= CITY.beachStart - BEACH_GUARD) nz = CITY.beachStart - BEACH_GUARD - 2;
      this.target = { x: nx, z: nz };
    }

    // Apply transform (y is bob-modulated below)
    const swingScale = clamp(this.speed / WALK_SPEED, 0, 1.3);
    this._phase += dt * (4 + this.speed * 2.5);

    const swing = Math.sin(this._phase) * 0.6 * swingScale;
    this.legs[0].rotation.x = swing;
    this.legs[1].rotation.x = -swing;
    this.arms[0].rotation.x = -swing * 0.7;
    this.arms[1].rotation.x = swing * 0.7;

    const bob = Math.abs(Math.sin(this._phase * 2)) * 0.035 * swingScale;
    this.group.position.set(this.position.x, bob, this.position.z);
    this.group.rotation.y = this.heading;
  }

  dispose() {
    if (this.group.parent) this.group.parent.remove(this.group);
    // Shared geo/mat are owned by the module; PedestrianCrowd.dispose() frees those.
    this.legs = null;
    this.arms = null;
  }
}

// ---------- PedestrianCrowd ----------
export class PedestrianCrowd {
  constructor(scene, layout, count = 60) {
    this.scene = scene;
    this.layout = layout;
    this.peds = [];
    // Reusable scratch vector so update() never allocates in the hot loop.
    this._tmp = new THREE.Vector3();

    // Hard scene-cost cap: even if the caller asks for many more, we silently
    // clamp. 20 humanoids is already plenty of visible street life.
    count = Math.min(count, MAX_PEDS);

    if (!layout || !Array.isArray(layout.blocks) || layout.blocks.length === 0) {
      // Nothing to spawn against; still construct empty crowd.
      return;
    }

    for (let i = 0; i < count; i++) {
      const p = new Pedestrian(scene);
      this._placeOnRandomSidewalk(p);
      this.peds.push(p);
    }
  }

  // Place (or re-place) a pedestrian on a sidewalk somewhere on the map.
  // If nearPos is given, prefer blocks within [minDist, maxDist] of it.
  _placeOnRandomSidewalk(ped, nearPos = null, minDist = 0, maxDist = Infinity) {
    const blocks = this.layout.blocks;
    if (!blocks.length) return;

    // Filter candidate blocks by distance band, if requested
    let candidates = blocks;
    if (nearPos && (minDist > 0 || isFinite(maxDist))) {
      const filtered = blocks.filter((b) => {
        const d = Math.hypot(b.cx - nearPos.x, b.cz - nearPos.z);
        return d >= minDist && d <= maxDist;
      });
      if (filtered.length > 0) candidates = filtered;
    }

    let spawn = null;
    let waypoint = null;

    for (let attempt = 0; attempt < 10; attempt++) {
      const block = pick(candidates);
      const side = randInt(0, 3); // 0=N(-z), 1=S(+z), 2=E(+x), 3=W(-x)
      const t = rand(-EDGE_HALF, EDGE_HALF);

      let x, z;
      switch (side) {
        case 0: x = block.cx + t;             z = block.cz - SIDEWALK_OFFSET; break;
        case 1: x = block.cx + t;             z = block.cz + SIDEWALK_OFFSET; break;
        case 2: x = block.cx + SIDEWALK_OFFSET; z = block.cz + t;             break;
        default: x = block.cx - SIDEWALK_OFFSET; z = block.cz + t;             break;
      }
      if (z >= CITY.beachStart - BEACH_GUARD) continue;

      // Waypoint along the same edge, offset 5-15m
      const dir = Math.random() < 0.5 ? -1 : 1;
      const wpT = clamp(t + dir * rand(5, 15), -EDGE_HALF, EDGE_HALF);
      let wx, wz;
      switch (side) {
        case 0: wx = block.cx + wpT;              wz = block.cz - SIDEWALK_OFFSET; break;
        case 1: wx = block.cx + wpT;              wz = block.cz + SIDEWALK_OFFSET; break;
        case 2: wx = block.cx + SIDEWALK_OFFSET;  wz = block.cz + wpT;              break;
        default: wx = block.cx - SIDEWALK_OFFSET; wz = block.cz + wpT;              break;
      }
      if (wz >= CITY.beachStart - BEACH_GUARD) wz = CITY.beachStart - BEACH_GUARD - 2;

      spawn = { x, z };
      waypoint = { x: wx, z: wz };
      break;
    }

    if (!spawn) return; // very unlikely; leave pedestrian where it is

    ped.position.set(spawn.x, 0, spawn.z);
    ped.heading = Math.random() * TAU;
    ped.speed = 0;
    ped._phase = Math.random() * TAU;
    ped.target = waypoint;
    ped.group.position.set(spawn.x, 0, spawn.z);
    ped.group.rotation.y = ped.heading;
  }

  update(dt, playerPos) {
    // Squared thresholds — keep sqrt out of the hot loop.
    const animD2 = ANIM_DIST * ANIM_DIST;
    const visD2 = VISIBLE_DIST * VISIBLE_DIST;
    const recycD2 = RECYCLE_DIST * RECYCLE_DIST;
    const havePlayer = !!playerPos;
    const px = havePlayer ? playerPos.x : 0;
    const pz = havePlayer ? playerPos.z : 0;

    for (const p of this.peds) {
      let d2 = 0;
      if (havePlayer) {
        const dx = p.position.x - px;
        const dz = p.position.z - pz;
        d2 = dx * dx + dz * dz;
      }

      // Visibility cull: far peds still exist (so recycle works) but cost
      // nothing in the render pass.
      const shouldShow = !havePlayer || d2 <= visD2;
      if (p.group.visible !== shouldShow) p.group.visible = shouldShow;

      // Animation/walking gate: only update peds the player can reasonably
      // notice. Beyond ANIM_DIST they freeze in place until recycled.
      // ALSO skip peds whose group is owned by the AI NPC BrainSystem
      // (`userData.brainOverride`) so the brain's intent executor can move
      // them without the built-in wander logic fighting it.
      if (
        (!havePlayer || d2 <= animD2) &&
        p.group?.userData?.brainOverride !== true
      ) {
        p.update(dt);
      }

      // Recycle: same threshold as before. We use the pre-update distance,
      // which is within 0.1m of the post-update value at walking speed and
      // therefore irrelevant against a 220m threshold.
      if (havePlayer && d2 > recycD2) {
        this._placeOnRandomSidewalk(p, playerPos, RESPAWN_MIN_DIST, RESPAWN_MAX_DIST);
      }
    }
  }

  // Removes (does not ragdoll) any pedestrian within `radius` of `pos`. Returns # removed.
  despawnNear(pos, radius) {
    const r2 = radius * radius;
    let removed = 0;
    for (let i = this.peds.length - 1; i >= 0; i--) {
      const p = this.peds[i];
      const dx = p.position.x - pos.x;
      const dz = p.position.z - pos.z;
      if (dx * dx + dz * dz <= r2) {
        p.dispose();
        this.peds.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  count() {
    return this.peds.length;
  }

  dispose() {
    for (const p of this.peds) p.dispose();
    this.peds.length = 0;
    disposeShared();
  }
}
