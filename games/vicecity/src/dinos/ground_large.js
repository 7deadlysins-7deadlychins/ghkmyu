/**
 * ground_large.js - Large ground dinosaurs.
 *
 * Builds and animates the big ground species (T-Rex, Brachiosaurus,
 * Triceratops) as articulated THREE.Group rigs with walk, tail, neck, jaw, and
 * body-bob motion. Geometries and Lambert materials are shared per species, no
 * mesh casts shadows, and distance gates skip animation/rendering for far-off
 * dinos. Each LargeDino wanders the map via waypoints.
 */
import * as THREE from "three";
import { dampAngle, rand, TAU } from "../utils.js";

// Species this module knows how to spawn.
export const KINDS = ["trex", "brachiosaurus", "triceratops"];

// Distance bands (squared comparisons used in the hot path).
//   d > ANIM_DIST : skip per-joint animation, keep position integration cheap.
//   d > VISIBLE_DIST: cull the whole group from the render pass.
const ANIM_DIST = 120;
const VISIBLE_DIST = 200;
const ARRIVE_DIST = 3;

// ---------------------------------------------------------------------------
// Shared GPU resources keyed by species. Lazy-initialized on first use so the
// cost of constructing a species's geos/mats is paid once, and only if that
// species ever appears in the world. Every LargeDino of a given species
// reuses these exact instances, so 20 T-Rexes still amount to one set of
// geometries and one set of materials on the GPU. This mirrors the pattern
// used in vehicle.js and pedestrians.js.
//
// All materials are MeshLambertMaterial — the cheap fragment shader is plenty
// for these big low-poly silhouettes; PBR roughness/metalness sampling buys
// nothing visible here. Shadow casting/receiving is disabled on every mesh
// (see makeMesh) because the shadow pass on N animated large meshes was the
// dominant per-frame cost in early profiling.
// ---------------------------------------------------------------------------
const _shared = { trex: null, brachiosaurus: null, triceratops: null };

function getShared(kind) {
  if (_shared[kind]) return _shared[kind];
  if (kind === "trex") _shared.trex = buildTRexShared();
  else if (kind === "brachiosaurus") _shared.brachiosaurus = buildBrachioShared();
  else if (kind === "triceratops") _shared.triceratops = buildTriceratopsShared();
  return _shared[kind];
}

function buildTRexShared() {
  // Pre-rotate cylinders that should lie along Z so we don't pay for a
  // per-mesh rotation matrix on every instance.
  const neckGeo = new THREE.CylinderGeometry(0.5, 0.55, 0.9, 8);
  neckGeo.rotateX(Math.PI / 2);
  const armGeo = new THREE.CylinderGeometry(0.12, 0.08, 0.6, 6);
  armGeo.rotateX(Math.PI / 2);
  return {
    bodyGeo: new THREE.BoxGeometry(1.4, 1.6, 3.5),
    bellyGeo: new THREE.BoxGeometry(1.42, 0.5, 3.2),
    neckGeo,
    headGeo: new THREE.BoxGeometry(1.0, 1.0, 1.8),
    jawGeo: new THREE.BoxGeometry(0.95, 0.3, 1.4),
    tailGeos: [
      new THREE.BoxGeometry(1.2, 1.1, 1.4),
      new THREE.BoxGeometry(0.95, 0.9, 1.4),
      new THREE.BoxGeometry(0.7, 0.7, 1.4),
      new THREE.BoxGeometry(0.45, 0.5, 1.4),
    ],
    thighGeo: new THREE.CylinderGeometry(0.45, 0.35, 1.5, 8),
    shinGeo: new THREE.CylinderGeometry(0.28, 0.22, 1.2, 8),
    footGeo: new THREE.BoxGeometry(0.55, 0.25, 0.95),
    armGeo,
    eyeGeo: new THREE.SphereGeometry(0.08, 6, 6),
    bodyMat: new THREE.MeshLambertMaterial({ color: 0x4a5a36 }),
    bellyMat: new THREE.MeshLambertMaterial({ color: 0x9c9264 }),
    jawMat: new THREE.MeshLambertMaterial({ color: 0x6b5a3a }),
    eyeMat: new THREE.MeshLambertMaterial({
      color: 0xff2020,
      emissive: 0xff2020,
      emissiveIntensity: 1.0,
    }),
  };
}

function buildBrachioShared() {
  return {
    bodyGeo: new THREE.BoxGeometry(3.0, 2.5, 5.0),
    bellyGeo: new THREE.BoxGeometry(2.8, 0.45, 4.8),
    legGeo: new THREE.CylinderGeometry(0.6, 0.7, 3.75, 8),
    tailGeos: [
      new THREE.BoxGeometry(1.1, 1.0, 1.5),
      new THREE.BoxGeometry(0.85, 0.85, 1.5),
      new THREE.BoxGeometry(0.65, 0.65, 1.5),
      new THREE.BoxGeometry(0.45, 0.5, 1.5),
      new THREE.BoxGeometry(0.25, 0.35, 1.5),
    ],
    // Neck taper, base->tip. Each segment is a stand-alone cylinder; at very
    // close range the joints between segments are visibly stair-stepped.
    neckGeos: [
      new THREE.CylinderGeometry(0.7, 0.78, 1.2, 8),
      new THREE.CylinderGeometry(0.6, 0.7, 1.2, 8),
      new THREE.CylinderGeometry(0.5, 0.6, 1.2, 8),
      new THREE.CylinderGeometry(0.42, 0.5, 1.2, 8),
      new THREE.CylinderGeometry(0.36, 0.42, 1.2, 8),
      new THREE.CylinderGeometry(0.3, 0.36, 1.2, 8),
    ],
    headGeo: new THREE.BoxGeometry(0.7, 0.55, 1.0),
    eyeGeo: new THREE.SphereGeometry(0.06, 6, 6),
    bodyMat: new THREE.MeshLambertMaterial({ color: 0x6a7a8c }),
    bellyMat: new THREE.MeshLambertMaterial({ color: 0xc9b896 }),
    eyeMat: new THREE.MeshLambertMaterial({ color: 0x111111 }),
  };
}

function buildTriceratopsShared() {
  return {
    bodyGeo: new THREE.BoxGeometry(1.6, 1.4, 3.0),
    legGeo: new THREE.CylinderGeometry(0.32, 0.36, 1.0, 8),
    footGeo: new THREE.BoxGeometry(0.5, 0.2, 0.55),
    headGeo: new THREE.BoxGeometry(1.0, 0.9, 1.2),
    frillGeo: new THREE.BoxGeometry(1.8, 1.6, 0.15),
    longHornGeo: new THREE.CylinderGeometry(0.06, 0.12, 0.95, 6),
    shortHornGeo: new THREE.CylinderGeometry(0.07, 0.13, 0.45, 6),
    tailGeos: [
      new THREE.BoxGeometry(0.7, 0.6, 0.9),
      new THREE.BoxGeometry(0.45, 0.4, 0.9),
    ],
    eyeGeo: new THREE.SphereGeometry(0.07, 6, 6),
    bodyMat: new THREE.MeshLambertMaterial({ color: 0x8c4a2c }),
    frillMat: new THREE.MeshLambertMaterial({ color: 0xe6d7b8 }),
    hornMat: new THREE.MeshLambertMaterial({ color: 0x222226 }),
    eyeMat: new THREE.MeshLambertMaterial({ color: 0x111111 }),
  };
}

function makeMesh(geo, mat) {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = false;
  m.receiveShadow = false;
  return m;
}

// ---------------------------------------------------------------------------
// LargeDino - one wandering ground dinosaur.
//
// Local frame convention (matches pedestrians.js): forward = +Z.
// So heading=0 faces +Z, and fwd = (sin(h), 0, cos(h)).
// ---------------------------------------------------------------------------
export class LargeDino {
  constructor(scene, kind, opts = {}) {
    if (!KINDS.includes(kind)) kind = "trex";
    this.kind = kind;
    this.scene = scene;
    this.scale = opts.scale ?? 1;
    this.wanderRadius = Math.max(4, opts.wanderRadius ?? 60);
    this.alive = true;

    const startX = opts.x ?? 0;
    const startZ = opts.z ?? 0;
    this.position = new THREE.Vector3(startX, 0, startZ);
    this.heading = opts.heading ?? 0;

    // Seed an initial waypoint a few metres ahead so the dino starts walking
    // immediately rather than spinning to "arrive" at (0, 0).
    this.target = {
      x: startX + Math.sin(this.heading) * 6,
      z: startZ + Math.cos(this.heading) * 6,
    };

    // Pre-allocated scratch — keeps the hot path allocation-free.
    this._tmp = new THREE.Vector3();
    this._phase = Math.random() * TAU;
    this._coarseTimer = 0;

    // Animated subgroups. Populated by whichever _build* method runs; the
    // rest stay null and are guarded against in _animate.
    this._legs = null;
    this._tailGroup = null;
    this._jawPivot = null;
    this._neckGroup = null;
    this._headPivot = null;
    this._torsoPivot = null;
    this._torsoBaseY = 0;
    this._headBaseY = 0;
    this._armL = null;
    this._armR = null;

    if (kind === "trex") {
      this.walkSpeed = 2.2;
      this.group = this._buildTRex();
    } else if (kind === "brachiosaurus") {
      this.walkSpeed = 1.4;
      this.group = this._buildBrachio();
    } else {
      this.walkSpeed = 2.6;
      this.group = this._buildTriceratops();
    }

    this.group.scale.setScalar(this.scale);
    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;
    scene.add(this.group);
  }

  // -- T-Rex --------------------------------------------------------------
  // ~5 m tall bipedal predator. Body, head, tail, arms hang off torsoPivot
  // so one sine bob lifts the whole upper body without lifting the feet.
  _buildTRex() {
    const s = getShared("trex");
    const root = new THREE.Group();

    const torso = new THREE.Group();
    torso.position.y = 2.6; // hip height
    torso.rotation.x = -0.12; // slight forward lean (head end dips)
    root.add(torso);
    this._torsoPivot = torso;
    this._torsoBaseY = 2.6;

    const body = makeMesh(s.bodyGeo, s.bodyMat);
    torso.add(body);
    const belly = makeMesh(s.bellyGeo, s.bellyMat);
    belly.position.y = -0.55;
    torso.add(belly);

    const neck = makeMesh(s.neckGeo, s.bodyMat);
    neck.position.set(0, 0.4, 2.0);
    torso.add(neck);

    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.85, 2.85);
    torso.add(headGroup);

    const head = makeMesh(s.headGeo, s.bodyMat);
    headGroup.add(head);

    // Jaw hinged at back-bottom of the head; negative rotation.x opens it.
    const jawPivot = new THREE.Group();
    jawPivot.position.set(0, -0.32, -0.5);
    headGroup.add(jawPivot);
    this._jawPivot = jawPivot;
    const jaw = makeMesh(s.jawGeo, s.jawMat);
    jaw.position.set(0, -0.1, 0.7);
    jawPivot.add(jaw);

    const eyeL = makeMesh(s.eyeGeo, s.eyeMat);
    eyeL.position.set(-0.32, 0.25, 0.55);
    headGroup.add(eyeL);
    const eyeR = makeMesh(s.eyeGeo, s.eyeMat);
    eyeR.position.set(0.32, 0.25, 0.55);
    headGroup.add(eyeR);

    // Tail extends along -Z and tapers.
    const tailGroup = new THREE.Group();
    tailGroup.position.set(0, 0.1, -1.7);
    torso.add(tailGroup);
    this._tailGroup = tailGroup;
    let tz = 0;
    for (let i = 0; i < 4; i++) {
      const seg = makeMesh(s.tailGeos[i], s.bodyMat);
      seg.position.set(0, -0.05 * i, -tz - 0.7);
      tailGroup.add(seg);
      tz += 1.4;
    }

    // Tiny arms sticking forward from the chest.
    const armL = makeMesh(s.armGeo, s.bodyMat);
    armL.position.set(-0.75, -0.25, 1.1);
    torso.add(armL);
    this._armL = armL;
    const armR = makeMesh(s.armGeo, s.bodyMat);
    armR.position.set(0.75, -0.25, 1.1);
    torso.add(armR);
    this._armR = armR;

    // Legs hang off the root (NOT the torso) so the body bob doesn't lift
    // the feet off the ground.
    const legL = this._buildTRexLeg(s);
    legL.position.set(-0.55, 2.6, -0.1);
    root.add(legL);
    const legR = this._buildTRexLeg(s);
    legR.position.set(0.55, 2.6, -0.1);
    root.add(legR);
    this._legs = [legL, legR];

    return root;
  }

  _buildTRexLeg(s) {
    // Leg group origin is the hip; rotating it about X swings the whole
    // thigh+shin+foot column from the hip joint.
    const leg = new THREE.Group();
    const thigh = makeMesh(s.thighGeo, s.bodyMat);
    thigh.position.y = -0.75;
    leg.add(thigh);
    const shin = makeMesh(s.shinGeo, s.bodyMat);
    shin.position.set(0, -1.95, 0.2);
    leg.add(shin);
    const foot = makeMesh(s.footGeo, s.bodyMat);
    foot.position.set(0, -2.55, 0.4);
    leg.add(foot);
    return leg;
  }

  // -- Brachiosaurus ------------------------------------------------------
  // Long-necked quadruped reaching ~10 m at the head. Pillar legs hang off
  // the root so the body's gentle bob doesn't lift the feet.
  _buildBrachio() {
    const s = getShared("brachiosaurus");
    const root = new THREE.Group();

    const torso = new THREE.Group();
    torso.position.y = 5.0; // body center
    root.add(torso);
    this._torsoPivot = torso;
    this._torsoBaseY = 5.0;

    const body = makeMesh(s.bodyGeo, s.bodyMat);
    torso.add(body);
    const belly = makeMesh(s.bellyGeo, s.bellyMat);
    belly.position.y = -1.025;
    torso.add(belly);

    // Hip at body bottom (y=3.75); cylinder length 3.75 reaches the ground.
    // Order matters for the pacing gait: [FL, FR, BL, BR].
    const legPositions = [
      [-1.2, 1.8],
      [1.2, 1.8],
      [-1.2, -1.8],
      [1.2, -1.8],
    ];
    const legs = [];
    for (const [x, z] of legPositions) {
      const leg = new THREE.Group();
      leg.position.set(x, 3.75, z);
      const thigh = makeMesh(s.legGeo, s.bodyMat);
      thigh.position.y = -1.875;
      leg.add(thigh);
      root.add(leg);
      legs.push(leg);
    }
    this._legs = legs;

    // Tail drags out along -Z, tapering and drooping.
    const tailGroup = new THREE.Group();
    tailGroup.position.set(0, -0.3, -2.5);
    torso.add(tailGroup);
    this._tailGroup = tailGroup;
    let tz = 0;
    for (let i = 0; i < 5; i++) {
      const seg = makeMesh(s.tailGeos[i], s.bodyMat);
      seg.position.set(0, -0.1 * (i + 1), -tz - 0.75);
      tailGroup.add(seg);
      tz += 1.5;
    }

    // Neck — 6 stand-alone cylinders climbing up and slightly forward.
    // neckGroup.rotation.y is the side-to-side sway.
    const neckGroup = new THREE.Group();
    neckGroup.position.set(0, 1.25, 2.3);
    torso.add(neckGroup);
    this._neckGroup = neckGroup;
    for (let i = 0; i < 6; i++) {
      const seg = makeMesh(s.neckGeos[i], s.bodyMat);
      const segY = 0.3 + i * 0.65;
      const segZ = 0.2 + i * 0.12;
      seg.position.set(0, segY, segZ);
      seg.rotation.x = 0.12; // gentle forward lean per segment
      neckGroup.add(seg);
    }

    // Head atop the neck. Animated bob writes to position.y around _headBaseY.
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 4.0, 1.0);
    neckGroup.add(headGroup);
    this._headPivot = headGroup;
    this._headBaseY = 4.0;

    const head = makeMesh(s.headGeo, s.bodyMat);
    headGroup.add(head);
    const eyeL = makeMesh(s.eyeGeo, s.eyeMat);
    eyeL.position.set(-0.25, 0.15, 0.4);
    headGroup.add(eyeL);
    const eyeR = makeMesh(s.eyeGeo, s.eyeMat);
    eyeR.position.set(0.25, 0.15, 0.4);
    headGroup.add(eyeR);

    return root;
  }

  // -- Triceratops --------------------------------------------------------
  // Low broad quadruped with frill + 3 horns. Pacing gait via diagonal pairs.
  _buildTriceratops() {
    const s = getShared("triceratops");
    const root = new THREE.Group();

    const torso = new THREE.Group();
    torso.position.y = 1.7; // body center (hip at 1.0)
    root.add(torso);
    this._torsoPivot = torso;
    this._torsoBaseY = 1.7;

    const body = makeMesh(s.bodyGeo, s.bodyMat);
    torso.add(body);

    // Hip at y=1.0; cylinder length 1.0 has bottom at world y=0.
    // Order: [FL, FR, BL, BR] so diagonal pacing uses (0,3) and (1,2).
    const legPositions = [
      [-0.7, 1.0],
      [0.7, 1.0],
      [-0.7, -1.0],
      [0.7, -1.0],
    ];
    const legs = [];
    for (const [x, z] of legPositions) {
      const leg = new THREE.Group();
      leg.position.set(x, 1.0, z);
      const thigh = makeMesh(s.legGeo, s.bodyMat);
      thigh.position.y = -0.5;
      leg.add(thigh);
      const foot = makeMesh(s.footGeo, s.bodyMat);
      foot.position.y = -1.05;
      leg.add(foot);
      root.add(leg);
      legs.push(leg);
    }
    this._legs = legs;

    // Short tapering tail.
    const tailGroup = new THREE.Group();
    tailGroup.position.set(0, -0.4, -1.5);
    torso.add(tailGroup);
    this._tailGroup = tailGroup;
    let tz = 0;
    for (let i = 0; i < 2; i++) {
      const seg = makeMesh(s.tailGeos[i], s.bodyMat);
      seg.position.set(0, -0.1 * (i + 1), -tz - 0.5);
      tailGroup.add(seg);
      tz += 0.9;
    }

    // Head pivot — small nod animation via rotation.x.
    const headPivot = new THREE.Group();
    headPivot.position.set(0, -0.1, 1.5);
    torso.add(headPivot);
    this._headPivot = headPivot;

    const head = makeMesh(s.headGeo, s.bodyMat);
    head.position.set(0, 0, 0.4);
    headPivot.add(head);

    // Frill behind the head, tilted back like a shield.
    const frill = makeMesh(s.frillGeo, s.frillMat);
    frill.position.set(0, 0.35, -0.15);
    frill.rotation.x = 0.2;
    headPivot.add(frill);

    // Two long brow horns pointing forward; after rotateX(PI/2) the cylinder
    // axis lies along +Z. Shaving 0.15 rad of that gives a slight upward tilt.
    const longHornL = makeMesh(s.longHornGeo, s.hornMat);
    longHornL.rotation.x = Math.PI / 2 - 0.15;
    longHornL.position.set(-0.3, 0.4, 0.95);
    headPivot.add(longHornL);
    const longHornR = makeMesh(s.longHornGeo, s.hornMat);
    longHornR.rotation.x = Math.PI / 2 - 0.15;
    longHornR.position.set(0.3, 0.4, 0.95);
    headPivot.add(longHornR);

    // Short snout horn — cylinder default axis along +Y, no rotation needed.
    const shortHorn = makeMesh(s.shortHornGeo, s.hornMat);
    shortHorn.position.set(0, 0.2, 1.05);
    headPivot.add(shortHorn);

    const eyeL = makeMesh(s.eyeGeo, s.eyeMat);
    eyeL.position.set(-0.32, 0.2, 0.55);
    headPivot.add(eyeL);
    const eyeR = makeMesh(s.eyeGeo, s.eyeMat);
    eyeR.position.set(0.32, 0.2, 0.55);
    headPivot.add(eyeR);

    return root;
  }

  // -- Public control -----------------------------------------------------

  setTarget(x, z) {
    this.target = { x, z };
  }

  // -- Hot path -----------------------------------------------------------
  update(dt, playerPos = null) {
    if (!this.alive) return;

    // Squared distance to player. Kept allocation-free.
    let d2 = 0;
    const havePlayer = !!playerPos;
    if (havePlayer) {
      const ddx = this.position.x - playerPos.x;
      const ddz = this.position.z - playerPos.z;
      d2 = ddx * ddx + ddz * ddz;
    }

    const veryFar = havePlayer && d2 > VISIBLE_DIST * VISIBLE_DIST;
    const far = havePlayer && d2 > ANIM_DIST * ANIM_DIST;

    if (this.group.visible !== !veryFar) this.group.visible = !veryFar;

    if (veryFar) {
      // Beyond the visibility cull we still want the dino to drift so it's
      // not magically frozen when the player wanders back. We do this in
      // coarse 2-second steps instead of every frame, and skip joint anim.
      this._coarseTimer += dt;
      if (this._coarseTimer > 2.0) {
        const step = this.walkSpeed * this._coarseTimer;
        this._coarseTimer = 0;
        const sx = Math.sin(this.heading);
        const sz = Math.cos(this.heading);
        this.position.x += sx * step;
        this.position.z += sz * step;
        this._pickWaypoint();
        this.group.position.x = this.position.x;
        this.group.position.z = this.position.z;
        this.group.rotation.y = this.heading;
      }
      return;
    }

    // Integrate toward current waypoint.
    const tx = this.target.x - this.position.x;
    const tz = this.target.z - this.position.z;
    const dist = Math.hypot(tx, tz);

    if (dist < ARRIVE_DIST) {
      this._pickWaypoint();
    } else {
      const inv = 1 / dist;
      const fx = tx * inv;
      const fz = tz * inv;
      const desiredHeading = Math.atan2(fx, fz);
      this.heading = dampAngle(this.heading, desiredHeading, 4, dt);

      // Walk along current facing direction (avoids moonwalk during turns).
      const sx = Math.sin(this.heading);
      const sz = Math.cos(this.heading);
      this.position.x += sx * this.walkSpeed * dt;
      this.position.z += sz * this.walkSpeed * dt;
    }

    this.group.position.x = this.position.x;
    this.group.position.z = this.position.z;
    this.group.rotation.y = this.heading;

    if (!far) {
      this._animate(dt);
    } else if (this._legs) {
      // Beyond ANIM_DIST: zero out the joints so the dino renders in a clean
      // neutral pose rather than freezing mid-swing.
      for (const l of this._legs) l.rotation.x = 0;
      if (this._tailGroup) this._tailGroup.rotation.y = 0;
      if (this._neckGroup) this._neckGroup.rotation.y = 0;
      if (this._jawPivot) this._jawPivot.rotation.x = 0;
      if (this._headPivot && this.kind === "triceratops") {
        this._headPivot.rotation.x = 0;
      }
      if (this._headPivot && this.kind === "brachiosaurus") {
        this._headPivot.position.y = this._headBaseY;
      }
      if (this._torsoPivot) this._torsoPivot.position.y = this._torsoBaseY;
    }
  }

  _animate(dt) {
    this._phase += dt * (2 + this.walkSpeed * 0.6);
    const phase = this._phase;

    if (this.kind === "trex") {
      const swing = Math.sin(phase) * 0.45;
      this._legs[0].rotation.x = swing;
      this._legs[1].rotation.x = -swing;
      this._tailGroup.rotation.y = Math.sin(phase * 0.7) * 0.22;
      // Always slightly open jaw, with a gentle chew.
      this._jawPivot.rotation.x = -(0.10 + Math.sin(phase * 1.3) * 0.06);
      this._torsoPivot.position.y = this._torsoBaseY + Math.sin(phase * 2) * 0.06;
      const armWiggle = Math.sin(phase) * 0.12;
      this._armL.rotation.x = armWiggle;
      this._armR.rotation.x = -armWiggle;
    } else if (this.kind === "brachiosaurus") {
      // Diagonal pacing: (FL+BR) opposite (FR+BL). Half-speed swing — these
      // legs are enormous and lumbering looks wrong if it's snappy.
      const swing = Math.sin(phase * 0.6) * 0.18;
      this._legs[0].rotation.x = swing;
      this._legs[3].rotation.x = swing;
      this._legs[1].rotation.x = -swing;
      this._legs[2].rotation.x = -swing;
      this._tailGroup.rotation.y = Math.sin(phase * 0.4) * 0.12;
      this._neckGroup.rotation.y = Math.sin(phase * 0.5) * 0.12;
      this._headPivot.position.y = this._headBaseY + Math.sin(phase * 0.8) * 0.15;
      this._torsoPivot.position.y = this._torsoBaseY + Math.sin(phase * 1.2) * 0.05;
    } else {
      // Triceratops: all four legs stomp in a pacing gait.
      const swing = Math.sin(phase) * 0.4;
      this._legs[0].rotation.x = swing;
      this._legs[3].rotation.x = swing;
      this._legs[1].rotation.x = -swing;
      this._legs[2].rotation.x = -swing;
      this._tailGroup.rotation.y = Math.sin(phase * 0.7) * 0.18;
      this._headPivot.rotation.x = Math.sin(phase * 1.3) * 0.08;
      this._torsoPivot.position.y = this._torsoBaseY + Math.sin(phase * 2) * 0.05;
    }
  }

  _pickWaypoint() {
    const ang = Math.random() * TAU;
    const r = rand(8, this.wanderRadius);
    this.target = {
      x: this.position.x + Math.cos(ang) * r,
      z: this.position.z + Math.sin(ang) * r,
    };
  }

  dispose() {
    this.alive = false;
    if (this.group && this.group.parent) {
      this.group.parent.remove(this.group);
    }
    // Do NOT dispose shared geometries/materials — they are owned at the
    // module level and reused by other instances of this species.
    this._legs = null;
    this._tailGroup = null;
    this._jawPivot = null;
    this._neckGroup = null;
    this._headPivot = null;
    this._torsoPivot = null;
    this._armL = null;
    this._armR = null;
  }
}

export function createDino(scene, kind, opts = {}) {
  return new LargeDino(scene, kind, opts);
}
