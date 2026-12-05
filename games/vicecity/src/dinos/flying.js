import * as THREE from "three";
import { TAU, clamp, damp, rand } from "../utils.js";

// ---------------------------------------------------------------------------
// Flying dinosaurs (pterosaurs) that orbit lazy circles above the city.
//
// Built to be cheap: every flier of the same species shares one set of
// geometries and materials (see getShared()), so 6 Pteranodons in the scene
// cost ~1× material/buffer upload, not 6×. Per-instance state is the
// THREE.Group hierarchy plus a handful of scalars for orbit + flap
// animation. The hot path (update) does zero allocations.
//
// All meshes are MeshLambertMaterial; nothing casts or receives shadows
// (default Object3D state — we never set the flags). Same rationale as the
// helicopter module: silhouettes at altitude don't benefit from shadow casts
// but absolutely pay for the extra shadow-camera pass.
//
// Coordinate convention matches Vehicle / Helicopter:
//   forward = (-sin h, 0, -cos h), so heading 0 = facing -Z.
// Orbit parameterisation: angle θ around (centerX, centerZ), position
//   (centerX + R cos θ, alt, centerZ + R sin θ). Tangent direction is
//   (-sin θ, 0, cos θ), which corresponds to heading h = π − θ (matching the
//   helicopter formula).
// ---------------------------------------------------------------------------

export const KINDS = ["pteranodon", "quetzalcoatlus", "microraptor"];

// ---- Shared singleton: lazy-built geometries + materials per species ----
//
// All flying dinos of the same species reach into the same bucket. The only
// per-instance work is the THREE.Group hierarchy and the animated wing-root
// rotations, which is what update() touches.
let _shared = null;
function getShared() {
  if (_shared) return _shared;

  // Wing-arm box with its inner end pinned at x=0, so the wing-root group's
  // rotation.z pivots at the body, not the mid-arm. BufferGeometry.translate
  // bakes the offset into the position buffer once; per-frame cost is the
  // same as a centred geometry.
  const armBox = (length, w, h) => {
    const g = new THREE.BoxGeometry(length, h, w);
    g.translate(length / 2, 0, 0);
    return g;
  };

  // Plane laid flat (normal +Y), inner edge at x=0, chord centred on z=0.
  // Same one-time bake idea: the membrane is hinged at its inner edge so a
  // single rotation.z on the wing-root flaps the whole wing assembly.
  const wingPlane = (width, depth) => {
    const g = new THREE.PlaneGeometry(width, depth);
    g.rotateX(-Math.PI / 2);
    g.translate(width / 2, 0, 0);
    return g;
  };

  // ---- Pteranodon: ~6 m wingspan, prominent crimson crest ----
  const pteranodon = {
    geo: {
      body: new THREE.CapsuleGeometry(0.22, 1.0, 4, 6),
      head: new THREE.SphereGeometry(0.18, 6, 4),
      beak: new THREE.ConeGeometry(0.1, 0.65, 6),
      crest: new THREE.BoxGeometry(0.05, 0.32, 0.55),
      tail: new THREE.BoxGeometry(0.08, 0.08, 0.5),
      humerus: armBox(1.1, 0.08, 0.08),
      forearm: armBox(1.6, 0.06, 0.06),
      membrane: wingPlane(2.7, 1.1),
    },
    body: new THREE.MeshLambertMaterial({ color: 0xa8a89e }),
    beak: new THREE.MeshLambertMaterial({ color: 0x8a8a82 }),
    membrane: new THREE.MeshLambertMaterial({
      color: 0xeae6dc,
      side: THREE.DoubleSide,
    }),
    crest: new THREE.MeshLambertMaterial({
      color: 0xa02828,
      emissive: 0x401010,
      emissiveIntensity: 0.6,
    }),
  };

  // ---- Quetzalcoatlus: ~11 m wingspan, long neck + beak ----
  // Mesh budget tight: dropped the dorsal ridge to fit in 14 meshes (body 1 +
  // neck 2 + head 1 + beak 1 + tail 1 + wings 2×4 = 14).
  const quetzalcoatlus = {
    geo: {
      body: new THREE.CapsuleGeometry(0.32, 1.5, 4, 6),
      head: new THREE.SphereGeometry(0.22, 6, 4),
      beak: new THREE.ConeGeometry(0.12, 1.4, 6),
      neckSeg: new THREE.CylinderGeometry(0.18, 0.14, 0.7, 6),
      tail: new THREE.BoxGeometry(0.1, 0.1, 0.45),
      humerus: armBox(1.5, 0.1, 0.1),
      forearm: armBox(1.8, 0.08, 0.08),
      finger: armBox(2.0, 0.06, 0.06),
      membrane: wingPlane(5.3, 1.7),
    },
    body: new THREE.MeshLambertMaterial({ color: 0xc7b78c }),
    beak: new THREE.MeshLambertMaterial({ color: 0xa89a72 }),
    membrane: new THREE.MeshLambertMaterial({
      color: 0xefe7d4,
      side: THREE.DoubleSide,
    }),
  };

  // ---- Microraptor: ~0.8 m wingspan, 4 wings, iridescent black ----
  const microraptor = {
    geo: {
      body: new THREE.BoxGeometry(0.08, 0.08, 0.28),
      head: new THREE.SphereGeometry(0.06, 6, 4),
      beak: new THREE.ConeGeometry(0.03, 0.08, 6),
      tail: new THREE.BoxGeometry(0.02, 0.02, 0.32),
      feather: new THREE.PlaneGeometry(0.08, 0.1),
      armWing: wingPlane(0.36, 0.18),
      legWing: wingPlane(0.22, 0.12),
    },
    body: new THREE.MeshLambertMaterial({ color: 0x121420 }),
    beak: new THREE.MeshLambertMaterial({ color: 0x3a2810 }),
    membrane: new THREE.MeshLambertMaterial({
      color: 0x2a2050,
      emissive: 0x06051a,
      emissiveIntensity: 0.5,
      side: THREE.DoubleSide,
    }),
  };

  _shared = { pteranodon, quetzalcoatlus, microraptor };
  return _shared;
}

// ---------------------------------------------------------------------------
// FlyingDino — one orbiting pterosaur. The constructor builds the THREE.Group
// hierarchy once; update() advances orbit angle, mutates a few scalars, and
// writes to existing transforms (no allocations).
// ---------------------------------------------------------------------------
export class FlyingDino {
  constructor(scene, kind, opts = {}) {
    this.scene = scene;
    this.kind = kind;

    // Orbit parameters. centerX/centerZ are mutated over time by the slow
    // drift in update(), which is what keeps fliers from tracing identical
    // circles lap after lap.
    this.centerX = opts.centerX ?? 0;
    this.centerZ = opts.centerZ ?? 0;
    this.altitude = opts.altitude ?? 70;
    this.radius = opts.radius ?? 180;
    this.speed = opts.speed ?? 18;
    this.angle = opts.startAngle ?? 0;
    this.scale = opts.scale ?? 1;

    // Synced with group.position / group.rotation.y in _updateTransform.
    this.position = new THREE.Vector3();
    this.heading = 0;

    // Animation accumulators.
    this._t = 0;        // total time (drives flap + bob phases)
    this._driftT = 0;   // time since last orbit-center retarget
    this._targetCX = this.centerX;
    this._targetCZ = this.centerZ;

    // Pre-allocated scratch; ensures the update path stays allocation-free
    // even if we later add a vector mid-computation.
    this._tmp = new THREE.Vector3();

    // Populated by _build(); the hot loop just writes group.rotation.z on
    // each entry's wing-root group.
    this._wings = [];

    this._build();
    scene.add(this.group);
    this._updateTransform();
    this.group.position.y = this.altitude;
    this.position.copy(this.group.position);
  }

  _build() {
    const SHARED = getShared();
    const data = SHARED[this.kind];

    const g = new THREE.Group();
    g.scale.setScalar(this.scale);

    if (this.kind === "pteranodon") {
      this._buildPteranodon(g, data);
      // Slow majestic flap with a mild glide envelope (amplitude breathes
      // between 0.55× and 1.0× of base over a 12.5 s cycle).
      this._flapHz = 0.6;
      this._flapAmp = 0.45;
      this._envHz = 0.08;
      this._envLow = 0.55;
      this._envHigh = 1.0;
    } else if (this.kind === "quetzalcoatlus") {
      this._buildQuetzalcoatlus(g, data);
      // Very slow flap with a deep glide envelope so the giant mostly holds
      // its wings extended and only beats them occasionally.
      this._flapHz = 0.25;
      this._flapAmp = 0.35;
      this._envHz = 0.05;
      this._envLow = 0.15;
      this._envHigh = 0.85;
    } else {
      // microraptor
      this._buildMicroraptor(g, data);
      // Frantic continuous flap, no glide envelope.
      this._flapHz = 3.0;
      this._flapAmp = 0.7;
      this._envHz = 0;
      this._envLow = 1.0;
      this._envHigh = 1.0;
    }

    this.group = g;
  }

  // Pteranodon: 11 meshes (body + head + beak + crest + tail + 2 × 3 wing).
  _buildPteranodon(g, data) {
    const { geo } = data;

    // Body capsule (built around Y) tilted so its long axis runs along Z.
    const body = new THREE.Mesh(geo.body, data.body);
    body.rotation.x = Math.PI / 2;
    g.add(body);

    const head = new THREE.Mesh(geo.head, data.body);
    head.position.set(0, 0.05, -0.85);
    g.add(head);

    // Cone-apex naturally points +Y; rotate -π/2 around X to aim it at -Z
    // (the project's forward direction).
    const beak = new THREE.Mesh(geo.beak, data.beak);
    beak.rotation.x = -Math.PI / 2;
    beak.position.set(0, 0.05, -1.3);
    g.add(beak);

    // Prominent crest tilted backward. Emissive crimson stays visible even
    // when the dino is silhouetted against bright sky.
    const crest = new THREE.Mesh(geo.crest, data.crest);
    crest.position.set(0, 0.28, -0.7);
    crest.rotation.x = 0.55;
    g.add(crest);

    const tail = new THREE.Mesh(geo.tail, data.body);
    tail.position.set(0, 0, 0.85);
    g.add(tail);

    this._addWings(g, data, {
      rootX: 0.18,
      rootY: 0.1,
      membraneY: -0.05,
      membraneZ: 0.3,
      segments: [
        { geo: geo.humerus, offsetX: 0 },
        { geo: geo.forearm, offsetX: 1.1 },
      ],
    });
  }

  // Quetzal: 14 meshes (body + 2 neck + head + beak + tail + 2 × 4 wing).
  _buildQuetzalcoatlus(g, data) {
    const { geo } = data;

    const body = new THREE.Mesh(geo.body, data.body);
    body.rotation.x = Math.PI / 2;
    g.add(body);

    // S-curved neck: two cylinder segments tilted in alternating directions
    // so the silhouette reads as a long bent neck instead of a stick.
    const neck1 = new THREE.Mesh(geo.neckSeg, data.body);
    neck1.position.set(0, 0.18, -1.1);
    neck1.rotation.x = -Math.PI / 2 + 0.45; // axis along -Z then tilt down-forward
    g.add(neck1);

    const neck2 = new THREE.Mesh(geo.neckSeg, data.body);
    neck2.position.set(0, 0.05, -1.7);
    neck2.rotation.x = -Math.PI / 2 - 0.05; // curve back toward horizontal
    g.add(neck2);

    const head = new THREE.Mesh(geo.head, data.body);
    head.position.set(0, 0.12, -2.1);
    g.add(head);

    // Very long beak — defining silhouette feature.
    const beak = new THREE.Mesh(geo.beak, data.beak);
    beak.rotation.x = -Math.PI / 2;
    beak.position.set(0, 0.12, -2.85);
    g.add(beak);

    const tail = new THREE.Mesh(geo.tail, data.body);
    tail.position.set(0, 0, 1.0);
    g.add(tail);

    this._addWings(g, data, {
      rootX: 0.28,
      rootY: 0.1,
      membraneY: -0.07,
      membraneZ: 0.4,
      segments: [
        { geo: geo.humerus, offsetX: 0 },
        { geo: geo.forearm, offsetX: 1.5 },
        { geo: geo.finger, offsetX: 1.5 + 1.8 },
      ],
    });
  }

  // Microraptor: 9 meshes (body + head + beak + tail + feather + 4 wings).
  _buildMicroraptor(g, data) {
    const { geo } = data;

    const body = new THREE.Mesh(geo.body, data.body);
    g.add(body);

    const head = new THREE.Mesh(geo.head, data.body);
    head.position.set(0, 0.04, -0.18);
    g.add(head);

    const beak = new THREE.Mesh(geo.beak, data.beak);
    beak.rotation.x = -Math.PI / 2;
    beak.position.set(0, 0.04, -0.26);
    g.add(beak);

    const tail = new THREE.Mesh(geo.tail, data.body);
    tail.position.set(0, 0, 0.3);
    g.add(tail);

    // Tail-tip feather plane, laid flat then rotated 45° around X for a
    // diamond silhouette (the famous fossil tail vane).
    const feather = new THREE.Mesh(geo.feather, data.membrane);
    feather.rotation.x = -Math.PI / 2;
    feather.rotation.z = Math.PI / 4;
    feather.position.set(0, 0, 0.48);
    g.add(feather);

    // ---- 4 wings ----
    // Front pair (arm wings): main lift surfaces, slightly forward of centre.
    for (const side of [1, -1]) {
      const root = new THREE.Group();
      root.position.set(side * 0.04, 0.02, -0.06);
      if (side === -1) root.rotation.y = Math.PI;
      const wing = new THREE.Mesh(geo.armWing, data.membrane);
      root.add(wing);
      g.add(root);
      this._wings.push({ group: root, phase: 0 });
    }
    // Hind pair (leg wings): smaller, behind centre, π/3 out of phase so
    // the animation reads as 4 wings rippling, not just two mirror flaps.
    for (const side of [1, -1]) {
      const root = new THREE.Group();
      root.position.set(side * 0.04, -0.02, 0.09);
      if (side === -1) root.rotation.y = Math.PI;
      const wing = new THREE.Mesh(geo.legWing, data.membrane);
      root.add(wing);
      g.add(root);
      this._wings.push({ group: root, phase: Math.PI / 3 });
    }
  }

  // Shared wing-builder for Pteranodon / Quetzal. Each wing is a small group
  // pivoting around its Z axis at the body; the LEFT wing root is mirrored
  // via rotation.y = π so both wings still flap synchronously when we just
  // write rotation.z on each. The membrane mesh's local Z is negated on the
  // left side to compensate for that mirror, keeping the membrane chord
  // behind the body on both sides (R_y(π) maps z → -z).
  _addWings(g, data, opts) {
    for (const side of [1, -1]) {
      const root = new THREE.Group();
      root.position.set(side * opts.rootX, opts.rootY, 0);
      if (side === -1) root.rotation.y = Math.PI;

      for (const seg of opts.segments) {
        const m = new THREE.Mesh(seg.geo, data.body);
        m.position.set(seg.offsetX, 0, 0);
        root.add(m);
      }

      const membrane = new THREE.Mesh(data.geo.membrane, data.membrane);
      membrane.position.set(
        0,
        opts.membraneY,
        side === 1 ? opts.membraneZ : -opts.membraneZ
      );
      root.add(membrane);

      g.add(root);
      this._wings.push({ group: root, phase: 0 });
    }
  }

  // Recompute orbit position + heading from the current angle/center.
  // Bob is applied separately in update() so we can write to position.y
  // exactly once per frame.
  _updateTransform() {
    const cx = this.centerX + Math.cos(this.angle) * this.radius;
    const cz = this.centerZ + Math.sin(this.angle) * this.radius;
    this.group.position.x = cx;
    this.group.position.z = cz;
    this.heading = Math.PI - this.angle;
    this.group.rotation.y = this.heading;
  }

  // Hot path: allocation-free. playerPos (if provided) needs only .x/.z.
  update(dt, playerPos = null) {
    // Distance cull. Past 400 m the dino is a speck against the sky and the
    // wing/bob/drift maths for ~6 fliers adds up, so freeze pose entirely.
    if (playerPos) {
      const dx = this.group.position.x - playerPos.x;
      const dz = this.group.position.z - playerPos.z;
      if (dx * dx + dz * dz > 160000) return; // 400 × 400
    }

    this._t += dt;
    this._driftT += dt;

    // Orbit advance: constant linear speed → ω = v / r.
    const omega = this.speed / Math.max(0.001, this.radius);
    this.angle += omega * dt;
    if (this.angle > TAU) this.angle -= TAU;
    if (this.angle < 0) this.angle += TAU;

    // Every ~20 s pick a new orbit centre target and slowly drift toward it.
    // The drift is slow enough that the player perceives them as steady
    // orbiters, but stops the long-shot silhouette from being identical lap
    // after lap.
    if (this._driftT > 20) {
      this._driftT = 0;
      this._targetCX = rand(-600, 600);
      this._targetCZ = rand(-600, 600);
    }
    this.centerX = damp(this.centerX, this._targetCX, 0.05, dt);
    this.centerZ = damp(this.centerZ, this._targetCZ, 0.05, dt);

    this._updateTransform();

    // Vertical bob: ±1.5 m amplitude, 6 s period.
    const bob = Math.sin(this._t * (TAU / 6)) * 1.5;
    const y = this.altitude + bob;
    this.group.position.y = y;

    // Bank into the turn. Our orbit advances with positive ω so heading
    // h = π − θ is decreasing, which in the project's forward = -Z
    // convention is a right-hand turn. Right-side-down on the model maps to
    // negative rotation.z (rotation.z is applied before rotation.y under the
    // default XYZ Euler order, so it stays in the body frame). Bank target
    // scales with speed and is capped at ~34°.
    const bankTarget = -clamp(this.speed * 0.018, 0, 0.6);
    this.group.rotation.z = damp(this.group.rotation.z, bankTarget, 4, dt);

    // Wing flap. _flapHz / _flapAmp are per-species; _envLow/_envHigh
    // modulate amplitude over a slower envelope so big species "glide"
    // between flaps. For Microraptor envHz = 0 → envelope is a constant 1.0.
    const phase = this._t * TAU * this._flapHz;
    const envBase = (this._envLow + this._envHigh) * 0.5;
    const envAmp = (this._envHigh - this._envLow) * 0.5;
    const env = envBase + envAmp * Math.sin(this._t * TAU * this._envHz);
    const amp = this._flapAmp * env;
    for (let i = 0, n = this._wings.length; i < n; i++) {
      const w = this._wings[i];
      w.group.rotation.z = Math.sin(phase + w.phase) * amp;
    }

    this.position.copy(this.group.position);
  }

  dispose() {
    // Geometries + materials are module-level singletons reused by other
    // FlyingDino instances; do NOT dispose them or the next pteranodon you
    // build will render with freed buffers. We only remove the group; the
    // per-instance Groups + Meshes will be GC'd once nothing references them.
    this.scene.remove(this.group);
  }
}

// Convenience factory, matching the project's createXyz() naming.
export function createFlyingDino(scene, kind, opts = {}) {
  return new FlyingDino(scene, kind, opts);
}
