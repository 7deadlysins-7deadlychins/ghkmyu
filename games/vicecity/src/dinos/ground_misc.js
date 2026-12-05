import * as THREE from "three";
import { dampAngle, rand, TAU } from "../utils.js";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
//
// export const KINDS                          — list of species id strings
// export function createDino(scene, kind, o)  — factory returning a MiscDino
// export class MiscDino                       — per-instance dino class
//
// Spec: medium & small ground dinosaurs (Stegosaurus, Ankylosaurus,
// Velociraptor, Parasaurolophus, Compsognathus). Companion files own the
// big sauropods/T-Rex/Triceratops (`ground_large.js`) and flyers
// (`flying.js`); we never touch theirs and they never touch ours.
//
// Performance contract (must match the rest of the project):
//   * Module-level shared geometries per species, lazily built once.
//   * Module-level shared MeshLambertMaterial cache, keyed by color and
//     emissive params. Never `new THREE.Material(...)` per instance.
//   * No shadows on any mesh.
//   * No allocations in `update()` (`this._tmp` is the single scratch vector).
//   * Distance gates: skip animation past ANIM_DIST, hide past VISIBLE_DIST.
// ---------------------------------------------------------------------------

export const KINDS = [
  "stegosaurus",
  "ankylosaurus",
  "raptor",
  "parasaurolophus",
  "compsognathus",
];

const ANIM_DIST = 120;
const VISIBLE_DIST = 200;
const ARRIVE_DIST = 2.5;
const ARRIVE_DIST_SQ = ARRIVE_DIST * ARRIVE_DIST;
const ANIM_DIST_SQ = ANIM_DIST * ANIM_DIST;
const VISIBLE_DIST_SQ = VISIBLE_DIST * VISIBLE_DIST;

// ---------------------------------------------------------------------------
// Shared materials (one MeshLambertMaterial per unique (color, emissive)
// pair, reused across every dino instance and every species that happens to
// pick the same hex).
// ---------------------------------------------------------------------------
const _matCache = new Map();
function mat(color, emissive = 0, emissiveIntensity = 0) {
  const key = emissive
    ? `${color}|e${emissive}|i${emissiveIntensity}`
    : `${color}`;
  let m = _matCache.get(key);
  if (m) return m;
  if (emissive) {
    m = new THREE.MeshLambertMaterial({ color, emissive, emissiveIntensity });
  } else {
    m = new THREE.MeshLambertMaterial({ color });
  }
  _matCache.set(key, m);
  return m;
}

function noShadows(mesh) {
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

// Per-species lazy geometry pools. Each value is a plain object whose
// fields are BufferGeometries, sized for that species only.
const _geos = Object.create(null);

// =====================================================================
// STEGOSAURUS
// =====================================================================
function getStegoGeos() {
  if (_geos.stegosaurus) return _geos.stegosaurus;
  _geos.stegosaurus = {
    body:  new THREE.BoxGeometry(1.4, 1.4, 3.0),
    belly: new THREE.BoxGeometry(1.25, 0.35, 2.6),
    leg:   new THREE.CylinderGeometry(0.32, 0.38, 2.0, 8),
    neck:  new THREE.CylinderGeometry(0.28, 0.35, 0.9, 6),
    head:  new THREE.BoxGeometry(0.6, 0.5, 0.8),
    tailA: new THREE.BoxGeometry(0.7, 0.7, 0.9),
    tailB: new THREE.BoxGeometry(0.5, 0.5, 0.85),
    tailC: new THREE.BoxGeometry(0.3, 0.3, 0.7),
    plate: new THREE.BoxGeometry(0.78, 0.62, 0.1),
    spike: new THREE.ConeGeometry(0.09, 0.5, 6),
  };
  return _geos.stegosaurus;
}

function buildStego() {
  const G = getStegoGeos();
  const body  = mat(0x5e6b3a);
  const belly = mat(0x3e4c28);
  const plMat = mat(0xc04a2c, 0xc04a2c, 0.2);
  const g = new THREE.Group();

  const torso = noShadows(new THREE.Mesh(G.body, body));
  torso.position.y = 2.45;
  g.add(torso);

  const under = noShadows(new THREE.Mesh(G.belly, belly));
  under.position.y = 1.7;
  g.add(under);

  // 4 stout legs at the corners. Legs are not animated as sub-pivots —
  // we just rotate the cylinder around its mid-point, which gives a
  // perfectly acceptable lateral-sequence amble at this poly budget.
  const legs = [];
  const lp = [[-0.55, 1.05], [0.55, 1.05], [-0.55, -1.05], [0.55, -1.05]];
  for (let i = 0; i < 4; i++) {
    const leg = noShadows(new THREE.Mesh(G.leg, body));
    leg.position.set(lp[i][0], 1.0, lp[i][1]);
    g.add(leg);
    legs.push(leg);
  }

  // Neck — placed in world space (not via a tilted pivot) because the
  // stego's neck barely moves; an extra Group would just cost a matrix.
  const neck = noShadows(new THREE.Mesh(G.neck, body));
  neck.position.set(0, 2.55, 1.85);
  neck.rotation.x = Math.PI / 2 - 0.35;
  g.add(neck);

  const head = noShadows(new THREE.Mesh(G.head, body));
  head.position.set(0, 2.25, 2.35);
  g.add(head);

  // Tail pivots from a single group so we can swing the whole assembly
  // (including thagomizer) with one rotation per frame.
  const tailRoot = new THREE.Group();
  tailRoot.position.set(0, 2.4, -1.5);
  g.add(tailRoot);

  const tA = noShadows(new THREE.Mesh(G.tailA, body));
  tA.position.set(0, -0.05, -0.45);
  tailRoot.add(tA);
  const tB = noShadows(new THREE.Mesh(G.tailB, body));
  tB.position.set(0, -0.18, -1.25);
  tailRoot.add(tB);
  const tC = noShadows(new THREE.Mesh(G.tailC, body));
  tC.position.set(0, -0.30, -2.0);
  tailRoot.add(tC);

  // Thagomizer: 4 spikes fanned around the tip of the last segment.
  // Mounted on tailRoot so they swing with the tail.
  const thag = new THREE.Group();
  thag.position.set(0, -0.20, -2.35);
  tailRoot.add(thag);
  for (let i = 0; i < 4; i++) {
    const a = (i - 1.5) * 0.5;
    const sp = noShadows(new THREE.Mesh(G.spike, body));
    sp.position.set(Math.sin(a) * 0.22, Math.cos(a) * 0.22, 0);
    sp.rotation.z = -a;
    sp.rotation.x = Math.PI / 2;
    thag.add(sp);
  }

  // 6 plates along the spine, alternating left/right tilt and slightly
  // emissive so they catch the sunset.
  const plates = [];
  const plateZs = [1.4, 0.85, 0.3, -0.25, -0.8, -1.35];
  for (let i = 0; i < 6; i++) {
    const p = noShadows(new THREE.Mesh(G.plate, plMat));
    p.position.set(0, 3.45, plateZs[i]);
    p.rotation.y = (i % 2 === 0 ? 0.22 : -0.22);
    g.add(p);
    plates.push(p);
  }

  return { group: g, anim: { legs, tailRoot, plates } };
}

function animateStego(d) {
  const a = d._anim;
  const s = Math.sin(d._phase) * 0.4;
  a.legs[0].rotation.x = s;
  a.legs[3].rotation.x = s;
  a.legs[1].rotation.x = -s;
  a.legs[2].rotation.x = -s;
  a.tailRoot.rotation.y = Math.sin(d._phase * 0.6) * 0.18;
  for (let i = 0; i < 6; i++) {
    a.plates[i].rotation.z = Math.sin(d._phase * 1.5 + i * 0.7) * 0.05;
  }
}

// =====================================================================
// ANKYLOSAURUS
// =====================================================================
function getAnkyGeos() {
  if (_geos.ankylosaurus) return _geos.ankylosaurus;
  _geos.ankylosaurus = {
    body:    new THREE.BoxGeometry(1.8, 0.9, 3.2),
    leg:     new THREE.CylinderGeometry(0.32, 0.38, 0.95, 8),
    head:    new THREE.BoxGeometry(0.75, 0.34, 0.6),
    beak:    new THREE.BoxGeometry(0.45, 0.16, 0.22),
    tailA:   new THREE.BoxGeometry(0.55, 0.55, 0.85),
    tailB:   new THREE.BoxGeometry(0.40, 0.40, 0.75),
    clubA:   new THREE.SphereGeometry(0.48, 8, 6),
    clubB:   new THREE.BoxGeometry(0.40, 0.40, 0.40),
    osteoSm: new THREE.BoxGeometry(0.22, 0.18, 0.22),
    osteoBg: new THREE.BoxGeometry(0.32, 0.20, 0.32),
    pyramid: new THREE.ConeGeometry(0.18, 0.30, 4),
  };
  return _geos.ankylosaurus;
}

function buildAnky() {
  const G = getAnkyGeos();
  const body = mat(0x6a5640);
  const dark = mat(0x3e3026);
  const g = new THREE.Group();

  const torso = noShadows(new THREE.Mesh(G.body, body));
  torso.position.y = 1.15;
  g.add(torso);

  const head = noShadows(new THREE.Mesh(G.head, body));
  head.position.set(0, 1.0, 1.85);
  g.add(head);

  const beak = noShadows(new THREE.Mesh(G.beak, dark));
  beak.position.set(0, 0.9, 2.22);
  g.add(beak);

  // 4 short stubby legs.
  const legs = [];
  const lp = [[-0.7, 1.1], [0.7, 1.1], [-0.7, -1.1], [0.7, -1.1]];
  for (let i = 0; i < 4; i++) {
    const leg = noShadows(new THREE.Mesh(G.leg, body));
    leg.position.set(lp[i][0], 0.47, lp[i][1]);
    g.add(leg);
    legs.push(leg);
  }

  // Tail with a HUGE club. Tail swings aggressively in animate().
  const tailRoot = new THREE.Group();
  tailRoot.position.set(0, 1.1, -1.6);
  g.add(tailRoot);

  const tA = noShadows(new THREE.Mesh(G.tailA, body));
  tA.position.set(0, 0, -0.45);
  tailRoot.add(tA);
  const tB = noShadows(new THREE.Mesh(G.tailB, body));
  tB.position.set(0, -0.05, -1.15);
  tailRoot.add(tB);

  const clubA = noShadows(new THREE.Mesh(G.clubA, dark));
  clubA.position.set(0, 0.0, -1.7);
  tailRoot.add(clubA);
  const clubB = noShadows(new THREE.Mesh(G.clubB, dark));
  clubB.position.set(0, -0.15, -1.55);
  tailRoot.add(clubB);

  // Armor: 9 osteoderms scattered across the top of the body. Mix of
  // small boxes, big boxes, and squat 4-sided pyramids.
  const armor = [
    [-0.55, 0.05,  1.0,  "sm"],
    [ 0.55, 0.05,  1.0,  "sm"],
    [-0.65, 0.10,  0.2,  "bg"],
    [ 0.65, 0.10,  0.2,  "bg"],
    [-0.40, 0.12, -0.4,  "py"],
    [ 0.40, 0.12, -0.4,  "py"],
    [-0.70, 0.05, -1.1,  "sm"],
    [ 0.70, 0.05, -1.1,  "sm"],
    [ 0.00, 0.18, -0.2,  "py"],
  ];
  for (let i = 0; i < armor.length; i++) {
    const [x, dy, z, k] = armor[i];
    const geo = k === "sm" ? G.osteoSm : k === "bg" ? G.osteoBg : G.pyramid;
    const o = noShadows(new THREE.Mesh(geo, dark));
    o.position.set(x, 1.6 + dy, z);
    g.add(o);
  }

  return { group: g, anim: { legs, tailRoot } };
}

function animateAnky(d) {
  const a = d._anim;
  const s = Math.sin(d._phase) * 0.3;
  a.legs[0].rotation.x = s;
  a.legs[3].rotation.x = s;
  a.legs[1].rotation.x = -s;
  a.legs[2].rotation.x = -s;
  // BIG, slow tail swing — visible from far away. Signature ankylo.
  a.tailRoot.rotation.y = Math.sin(d._phase * 0.5) * 0.45;
}

// =====================================================================
// VELOCIRAPTOR
// =====================================================================
function getRaptorGeos() {
  if (_geos.raptor) return _geos.raptor;
  _geos.raptor = {
    body:   new THREE.BoxGeometry(0.5, 0.5, 1.6),
    belly:  new THREE.BoxGeometry(0.45, 0.18, 1.4),
    stripe: new THREE.BoxGeometry(0.12, 0.05, 0.22),
    neck:   new THREE.CylinderGeometry(0.13, 0.16, 0.55, 6),
    head:   new THREE.BoxGeometry(0.28, 0.28, 0.55),
    jaw:    new THREE.BoxGeometry(0.22, 0.10, 0.42),
    eye:    new THREE.SphereGeometry(0.07, 6, 6),
    thigh:  new THREE.CylinderGeometry(0.11, 0.13, 0.55, 6),
    shin:   new THREE.CylinderGeometry(0.08, 0.10, 0.55, 6),
    foot:   new THREE.BoxGeometry(0.16, 0.08, 0.32),
    sickle: new THREE.ConeGeometry(0.06, 0.20, 6),
    arm:    new THREE.CylinderGeometry(0.06, 0.07, 0.40, 6),
    hand:   new THREE.BoxGeometry(0.10, 0.05, 0.20),
    tailA:  new THREE.CylinderGeometry(0.10, 0.13, 0.60, 6),
    tailB:  new THREE.CylinderGeometry(0.07, 0.10, 0.60, 6),
    tailC:  new THREE.CylinderGeometry(0.04, 0.07, 0.60, 6),
  };
  return _geos.raptor;
}

function buildRaptor() {
  const G = getRaptorGeos();
  const body  = mat(0x7d4a26);
  const belly = mat(0xe6c79a);
  const dark  = mat(0x2a1a0e);
  const eye   = mat(0xffd966, 0xffd966, 0.6);
  const g = new THREE.Group();

  // The body+head+tail+arms all live inside bodyGrp so we can tilt the
  // torso forward (theropod posture) without lifting the feet off the
  // ground. The leg hip pivots are children of g (NOT bodyGrp) so they
  // stay vertical and the feet plant correctly.
  const bodyGrp = new THREE.Group();
  bodyGrp.position.set(0, 1.20, 0);
  bodyGrp.rotation.x = -0.18;
  g.add(bodyGrp);

  bodyGrp.add(noShadows(new THREE.Mesh(G.body, body)));

  const bel = noShadows(new THREE.Mesh(G.belly, belly));
  bel.position.y = -0.17;
  bodyGrp.add(bel);

  for (let i = 0; i < 3; i++) {
    const st = noShadows(new THREE.Mesh(G.stripe, dark));
    st.position.set(0, 0.26, -0.5 + i * 0.5);
    bodyGrp.add(st);
  }

  // Neck angled up; head as its own group so we can dart it independently.
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 0.22, 0.85);
  neckPivot.rotation.x = Math.PI / 2 - 0.85;
  bodyGrp.add(neckPivot);
  const neckMesh = noShadows(new THREE.Mesh(G.neck, body));
  neckMesh.position.y = 0.27;
  neckPivot.add(neckMesh);

  const headGrp = new THREE.Group();
  headGrp.position.set(0, 0.55, 0.35);
  headGrp.rotation.x = 0.85; // counter-rotate so the head sits roughly level
  neckPivot.add(headGrp);

  headGrp.add(noShadows(new THREE.Mesh(G.head, body)));
  const jaw = noShadows(new THREE.Mesh(G.jaw, belly));
  jaw.position.set(0, -0.14, 0.05);
  jaw.rotation.x = 0.20; // open jaw
  headGrp.add(jaw);
  const eyeL = noShadows(new THREE.Mesh(G.eye, eye));
  eyeL.position.set(-0.11, 0.04, 0.16);
  headGrp.add(eyeL);
  const eyeR = noShadows(new THREE.Mesh(G.eye, eye));
  eyeR.position.set(0.11, 0.04, 0.16);
  headGrp.add(eyeR);

  // Rigid, mostly horizontal tail for balance.
  const tailRoot = new THREE.Group();
  tailRoot.position.set(0, 0.0, -0.85);
  tailRoot.rotation.x = Math.PI / 2;
  bodyGrp.add(tailRoot);
  const tA = noShadows(new THREE.Mesh(G.tailA, body));
  tA.position.y = 0.30;
  tailRoot.add(tA);
  const tB = noShadows(new THREE.Mesh(G.tailB, body));
  tB.position.y = 0.85;
  tailRoot.add(tB);
  const tC = noShadows(new THREE.Mesh(G.tailC, body));
  tC.position.y = 1.40;
  tailRoot.add(tC);

  // 2 rear legs with hip + knee pivots, then foot + sickle claw.
  const legs = [];
  for (let side = 0; side < 2; side++) {
    const sx = side === 0 ? -0.20 : 0.20;

    const hip = new THREE.Group();
    hip.position.set(sx, 1.10, -0.05);
    g.add(hip);

    const thigh = noShadows(new THREE.Mesh(G.thigh, body));
    thigh.position.y = -0.28;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.set(0, -0.55, 0);
    hip.add(knee);

    const shin = noShadows(new THREE.Mesh(G.shin, body));
    shin.position.y = -0.28;
    knee.add(shin);

    const foot = noShadows(new THREE.Mesh(G.foot, body));
    foot.position.set(0, -0.58, 0.05);
    knee.add(foot);

    const claw = noShadows(new THREE.Mesh(G.sickle, dark));
    claw.position.set(0, -0.55, 0.18);
    claw.rotation.x = -1.2;
    knee.add(claw);

    legs.push({ hip, knee });
  }

  // 2 small arms with 3-finger box hand.
  for (let side = 0; side < 2; side++) {
    const sx = side === 0 ? -0.24 : 0.24;
    const shoulder = new THREE.Group();
    shoulder.position.set(sx, 0.05, 0.45);
    shoulder.rotation.x = 0.35;
    bodyGrp.add(shoulder);

    const arm = noShadows(new THREE.Mesh(G.arm, body));
    arm.position.y = -0.20;
    shoulder.add(arm);

    const hand = noShadows(new THREE.Mesh(G.hand, dark));
    hand.position.set(0, -0.44, 0.06);
    shoulder.add(hand);
  }

  return { group: g, anim: { legs, tailRoot, headGrp, neckPivot } };
}

function animateRaptor(d) {
  const a = d._anim;
  const s = Math.sin(d._phase);
  const c = Math.cos(d._phase);
  // High knee lift: hip swings, knee bends extra during the forward lift.
  const left = s;
  const right = -s;
  a.legs[0].hip.rotation.x = left * 0.7;
  a.legs[0].knee.rotation.x = Math.max(0, left) * 0.8;
  a.legs[1].hip.rotation.x = right * 0.7;
  a.legs[1].knee.rotation.x = Math.max(0, right) * 0.8;
  // Stiff balancing tail with the occasional twitch.
  a.tailRoot.rotation.z = Math.sin(d._phase * 0.5) * 0.12;
  a.tailRoot.rotation.x = Math.PI / 2 + c * 0.04;
  // Head darting + slight neck bob.
  a.headGrp.rotation.y = Math.sin(d._phase * 1.3) * 0.20;
  a.neckPivot.rotation.x = (Math.PI / 2 - 0.85) + Math.sin(d._phase * 2) * 0.05;
}

// =====================================================================
// PARASAUROLOPHUS
// =====================================================================
function getParaGeos() {
  if (_geos.parasaurolophus) return _geos.parasaurolophus;
  _geos.parasaurolophus = {
    body:   new THREE.BoxGeometry(1.0, 1.0, 2.5),
    belly:  new THREE.BoxGeometry(0.9, 0.32, 2.2),
    neck:   new THREE.CylinderGeometry(0.25, 0.32, 1.0, 6),
    head:   new THREE.BoxGeometry(0.45, 0.45, 0.7),
    snout:  new THREE.BoxGeometry(0.55, 0.18, 0.45),
    crest:  new THREE.CylinderGeometry(0.13, 0.08, 1.4, 8),
    stripe: new THREE.BoxGeometry(0.20, 0.06, 0.12),
    thigh:  new THREE.CylinderGeometry(0.20, 0.25, 0.90, 8),
    shin:   new THREE.CylinderGeometry(0.16, 0.20, 0.90, 8),
    foot:   new THREE.BoxGeometry(0.30, 0.15, 0.50),
    arm:    new THREE.CylinderGeometry(0.10, 0.13, 0.55, 6),
    hand:   new THREE.BoxGeometry(0.16, 0.08, 0.18),
    tailA:  new THREE.CylinderGeometry(0.20, 0.28, 0.85, 6),
    tailB:  new THREE.CylinderGeometry(0.13, 0.20, 0.80, 6),
    tailC:  new THREE.CylinderGeometry(0.06, 0.13, 0.80, 6),
  };
  return _geos.parasaurolophus;
}

function buildPara() {
  const G = getParaGeos();
  const body  = mat(0x3a8c8a);
  const belly = mat(0xc8e6e0);
  const crest = mat(0x2050a0);
  const g = new THREE.Group();

  // Same tilt trick as the raptor: torso pivot for the hadrosaur lean.
  const bodyGrp = new THREE.Group();
  bodyGrp.position.set(0, 2.10, 0);
  bodyGrp.rotation.x = -0.22;
  g.add(bodyGrp);

  bodyGrp.add(noShadows(new THREE.Mesh(G.body, body)));

  const bel = noShadows(new THREE.Mesh(G.belly, belly));
  bel.position.y = -0.34;
  bodyGrp.add(bel);

  // Neck up-and-forward; head re-leveled inside a child group.
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 0.45, 1.3);
  neckPivot.rotation.x = Math.PI / 2 - 1.0;
  bodyGrp.add(neckPivot);
  const neckMesh = noShadows(new THREE.Mesh(G.neck, body));
  neckMesh.position.y = 0.5;
  neckPivot.add(neckMesh);

  const headGrp = new THREE.Group();
  headGrp.position.set(0, 1.05, 0);
  headGrp.rotation.x = 1.0;
  neckPivot.add(headGrp);

  headGrp.add(noShadows(new THREE.Mesh(G.head, body)));
  const snout = noShadows(new THREE.Mesh(G.snout, body));
  snout.position.set(0, -0.07, 0.4);
  headGrp.add(snout);

  // Iconic crest — long tube angled backward and slightly down.
  const crestMesh = noShadows(new THREE.Mesh(G.crest, crest));
  crestMesh.position.set(0, 0.28, -0.6);
  crestMesh.rotation.x = -1.2; // backward and down off the skull
  headGrp.add(crestMesh);

  for (let i = 0; i < 3; i++) {
    const st = noShadows(new THREE.Mesh(G.stripe, body));
    st.position.set(0, 0.4 - i * 0.18, -0.9 - i * 0.22);
    st.rotation.x = -1.2;
    headGrp.add(st);
  }

  // Tail (segmented cylinders, mostly horizontal).
  const tailRoot = new THREE.Group();
  tailRoot.position.set(0, -0.10, -1.3);
  tailRoot.rotation.x = Math.PI / 2;
  bodyGrp.add(tailRoot);
  const tA = noShadows(new THREE.Mesh(G.tailA, body));
  tA.position.y = 0.42;
  tailRoot.add(tA);
  const tB = noShadows(new THREE.Mesh(G.tailB, body));
  tB.position.y = 1.20;
  tailRoot.add(tB);
  const tC = noShadows(new THREE.Mesh(G.tailC, body));
  tC.position.y = 1.95;
  tailRoot.add(tC);

  // 2 strong rear legs.
  const legs = [];
  for (let side = 0; side < 2; side++) {
    const sx = side === 0 ? -0.32 : 0.32;

    const hip = new THREE.Group();
    hip.position.set(sx, 1.95, -0.10);
    g.add(hip);

    const thigh = noShadows(new THREE.Mesh(G.thigh, body));
    thigh.position.y = -0.45;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.set(0, -0.90, 0);
    hip.add(knee);

    const shin = noShadows(new THREE.Mesh(G.shin, body));
    shin.position.y = -0.45;
    knee.add(shin);

    const foot = noShadows(new THREE.Mesh(G.foot, body));
    foot.position.set(0, -0.95, 0.10);
    knee.add(foot);

    legs.push({ hip, knee });
  }

  // 2 smaller front arms.
  for (let side = 0; side < 2; side++) {
    const sx = side === 0 ? -0.42 : 0.42;
    const shoulder = new THREE.Group();
    shoulder.position.set(sx, 0.10, 0.7);
    shoulder.rotation.x = 0.45;
    bodyGrp.add(shoulder);

    const arm = noShadows(new THREE.Mesh(G.arm, body));
    arm.position.y = -0.28;
    shoulder.add(arm);
    const hand = noShadows(new THREE.Mesh(G.hand, body));
    hand.position.set(0, -0.58, 0.12);
    shoulder.add(hand);
  }

  return { group: g, anim: { legs, tailRoot, headGrp } };
}

function animatePara(d) {
  const a = d._anim;
  const s = Math.sin(d._phase);
  // Rolling bipedal walk.
  a.legs[0].hip.rotation.x = s * 0.55;
  a.legs[0].knee.rotation.x = Math.max(0, s) * 0.45;
  a.legs[1].hip.rotation.x = -s * 0.55;
  a.legs[1].knee.rotation.x = Math.max(0, -s) * 0.45;
  // Tail sway from the base of the spine.
  a.tailRoot.rotation.z = Math.sin(d._phase * 0.6) * 0.16;
  // Head bob with each step.
  a.headGrp.rotation.x = 1.0 + Math.sin(d._phase * 2) * 0.07;
}

// =====================================================================
// COMPSOGNATHUS
// =====================================================================
function getCompyGeos() {
  if (_geos.compsognathus) return _geos.compsognathus;
  _geos.compsognathus = {
    body:  new THREE.BoxGeometry(0.18, 0.18, 0.45),
    head:  new THREE.BoxGeometry(0.13, 0.12, 0.18),
    eye:   new THREE.SphereGeometry(0.022, 4, 4),
    spot:  new THREE.BoxGeometry(0.06, 0.025, 0.08),
    tail:  new THREE.CylinderGeometry(0.025, 0.06, 0.75, 6),
    thigh: new THREE.CylinderGeometry(0.035, 0.045, 0.22, 6),
    shin:  new THREE.CylinderGeometry(0.025, 0.035, 0.22, 6),
    foot:  new THREE.BoxGeometry(0.06, 0.03, 0.12),
  };
  return _geos.compsognathus;
}

function buildCompy() {
  const G = getCompyGeos();
  const body = mat(0xc8a566);
  const dark = mat(0x2a1a0e);
  const eye  = mat(0xffd966, 0xffd966, 0.6);
  const g = new THREE.Group();

  // Mini bodyGrp with a forward lean for that quick scurrying silhouette.
  const bodyGrp = new THREE.Group();
  bodyGrp.position.set(0, 0.45, 0);
  bodyGrp.rotation.x = -0.20;
  g.add(bodyGrp);

  bodyGrp.add(noShadows(new THREE.Mesh(G.body, body)));

  for (let i = 0; i < 3; i++) {
    const sp = noShadows(new THREE.Mesh(G.spot, dark));
    sp.position.set(0, 0.095, -0.12 + i * 0.12);
    bodyGrp.add(sp);
  }

  const headGrp = new THREE.Group();
  headGrp.position.set(0, 0.10, 0.27);
  headGrp.rotation.x = 0.20; // re-level the head against the body tilt
  bodyGrp.add(headGrp);

  headGrp.add(noShadows(new THREE.Mesh(G.head, body)));
  const eyeL = noShadows(new THREE.Mesh(G.eye, eye));
  eyeL.position.set(-0.045, 0.04, 0.04);
  headGrp.add(eyeL);
  const eyeR = noShadows(new THREE.Mesh(G.eye, eye));
  eyeR.position.set(0.045, 0.04, 0.04);
  headGrp.add(eyeR);

  // Long thin tail held straight back as a counter-balance.
  const tailRoot = new THREE.Group();
  tailRoot.position.set(0, 0.0, -0.22);
  tailRoot.rotation.x = Math.PI / 2;
  bodyGrp.add(tailRoot);
  const tail = noShadows(new THREE.Mesh(G.tail, body));
  tail.position.y = 0.38;
  tailRoot.add(tail);

  // 2 skinny rear legs.
  const legs = [];
  for (let side = 0; side < 2; side++) {
    const sx = side === 0 ? -0.07 : 0.07;

    const hip = new THREE.Group();
    hip.position.set(sx, 0.43, -0.02);
    g.add(hip);

    const thigh = noShadows(new THREE.Mesh(G.thigh, body));
    thigh.position.y = -0.11;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.set(0, -0.22, 0);
    hip.add(knee);

    const shin = noShadows(new THREE.Mesh(G.shin, body));
    shin.position.y = -0.11;
    knee.add(shin);

    const foot = noShadows(new THREE.Mesh(G.foot, body));
    foot.position.set(0, -0.225, 0.025);
    knee.add(foot);

    legs.push({ hip, knee });
  }

  return { group: g, anim: { legs, tailRoot, headGrp } };
}

function animateCompy(d) {
  const a = d._anim;
  const s = Math.sin(d._phase);
  const c = Math.cos(d._phase);
  // Fast scurry: bigger swing, sharper knee fold.
  a.legs[0].hip.rotation.x = s * 0.9;
  a.legs[0].knee.rotation.x = Math.max(0, s) * 1.0;
  a.legs[1].hip.rotation.x = -s * 0.9;
  a.legs[1].knee.rotation.x = Math.max(0, -s) * 1.0;
  // Tail held straight; tiny corrective twitch.
  a.tailRoot.rotation.z = c * 0.06;
  // Jerky head darts.
  a.headGrp.rotation.y = Math.sin(d._phase * 3.1) * 0.35;
}

// ---------------------------------------------------------------------------
// Species table
// ---------------------------------------------------------------------------
const SPECIES = {
  stegosaurus:     { walkSpeed: 2.0, turnLambda: 1.5, animFreq: 1.4, build: buildStego,  animate: animateStego  },
  ankylosaurus:    { walkSpeed: 1.6, turnLambda: 1.2, animFreq: 1.2, build: buildAnky,   animate: animateAnky   },
  raptor:          { walkSpeed: 5.5, turnLambda: 4.5, animFreq: 2.6, build: buildRaptor, animate: animateRaptor },
  parasaurolophus: { walkSpeed: 3.0, turnLambda: 2.5, animFreq: 1.8, build: buildPara,   animate: animatePara   },
  compsognathus:   { walkSpeed: 7.0, turnLambda: 6.0, animFreq: 3.4, build: buildCompy,  animate: animateCompy  },
};

// ---------------------------------------------------------------------------
// Factory + class
// ---------------------------------------------------------------------------
export function createDino(scene, kind, opts = {}) {
  return new MiscDino(scene, kind, opts);
}

export class MiscDino {
  constructor(scene, kind, opts = {}) {
    const spec = SPECIES[kind];
    if (!spec) throw new Error(`MiscDino: unknown kind "${kind}"`);

    this.kind = kind;
    this.scene = scene;
    this.scale = opts.scale ?? 1;
    this.wanderRadius = opts.wanderRadius ?? 50;
    this.walkSpeed = spec.walkSpeed;
    this.alive = true;

    this.position = new THREE.Vector3(opts.x ?? 0, 0, opts.z ?? 0);
    this.heading = opts.heading ?? 0;

    this._turnLambda = spec.turnLambda;
    this._animFreq = spec.animFreq;
    this._animator = spec.animate;
    this._phase = Math.random() * TAU;
    // Single scratch vector for the hot path (we keep movement maths in
    // scalars but the contract is to expose `_tmp` so future tweaks don't
    // need to allocate).
    this._tmp = new THREE.Vector3();
    // Mutable waypoint stored as a plain object; we never replace it,
    // we mutate in place — zero garbage per re-target.
    this._target = { x: this.position.x, z: this.position.z };
    this._pickNewTarget();

    const built = spec.build();
    this.group = built.group;
    this._anim = built.anim;

    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;
    if (this.scale !== 1) this.group.scale.setScalar(this.scale);

    scene.add(this.group);
  }

  setTarget(x, z) {
    this._target.x = x;
    this._target.z = z;
  }

  _pickNewTarget() {
    const ang = Math.random() * TAU;
    const r = rand(this.wanderRadius * 0.3, this.wanderRadius);
    this._target.x = this.position.x + Math.cos(ang) * r;
    this._target.z = this.position.z + Math.sin(ang) * r;
  }

  update(dt, playerPos = null) {
    // Distance gates against the player. We avoid sqrt by comparing
    // squared distances.
    let d2 = 0;
    if (playerPos) {
      const dx = this.position.x - playerPos.x;
      const dz = this.position.z - playerPos.z;
      d2 = dx * dx + dz * dz;
    }

    const visible = !playerPos || d2 <= VISIBLE_DIST_SQ;
    if (this.group.visible !== visible) this.group.visible = visible;

    // Wander tick happens regardless of distance so that, when the player
    // gets close again, the dinosaur isn't stuck on a stale waypoint.
    const tx = this._target.x - this.position.x;
    const tz = this._target.z - this.position.z;
    const tDist2 = tx * tx + tz * tz;

    if (tDist2 < ARRIVE_DIST_SQ) {
      this._pickNewTarget();
    } else {
      const desired = Math.atan2(tx, tz);
      this.heading = dampAngle(this.heading, desired, this._turnLambda, dt);
      const fx = Math.sin(this.heading);
      const fz = Math.cos(this.heading);
      this.position.x += fx * this.walkSpeed * dt;
      this.position.z += fz * this.walkSpeed * dt;
    }

    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;

    // Past ANIM_DIST we skip the per-mesh pose update entirely; the dino
    // is still wandering, just frozen-pose.
    if (playerPos && d2 > ANIM_DIST_SQ) return;
    if (!visible) return;

    this._phase += dt * (this.walkSpeed * this._animFreq + 0.5);
    this._animator(this);
  }

  dispose() {
    if (this.group && this.group.parent) this.group.parent.remove(this.group);
    this.alive = false;
    // Shared geo/mat are owned at module scope and reused — do NOT dispose
    // them per-instance.
  }
}
