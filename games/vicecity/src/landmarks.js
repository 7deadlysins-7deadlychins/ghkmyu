// Famous-Landmarks library for the in-game AI Game Master.
//
// The Game Master emits a `spawn_landmark` action with a `kind` string; the
// interpreter resolves it via `resolveKind` and drops a procedural mesh into
// the world via `spawnLandmark`. Each landmark is built from primitives only
// (Box / Cylinder / Cone / Sphere / Lathe) and re-uses module-level singleton
// geometries & materials — same `getShared` pattern used by `src/vehicle.js`
// and `src/world.js` — so spawning ten Taj Mahals does not balloon the GPU
// material/buffer count.
//
// All landmark meshes have `castShadow = false` and `receiveShadow = false`
// (enforced by a post-build traversal). All surfaces use `MeshLambertMaterial`
// (occasionally with `transparent: true` for glass) — never the more expensive
// MeshStandardMaterial. Emissive materials are used sparingly for the lamp on
// the lighthouse, the Statue of Liberty's torch flame, and a soft glow on the
// skyscraper.

import * as THREE from "three";

// ---------------------------------------------------------------------------
// Public catalogue
// ---------------------------------------------------------------------------
export const KINDS = [
  "taj_mahal",
  "eiffel_tower",
  "statue_of_liberty",
  "pyramid",
  "stonehenge",
  "big_ben",
  "skyscraper",
  "lighthouse",
  "windmill",
  "obelisk",
];

// ---------------------------------------------------------------------------
// Material cache
//
// Keyed by the full visible state (color + emissive + emissive intensity +
// transparent/opacity + side) so two landmark instances using the same
// "white marble" share exactly one material. Lambert is used everywhere; glass
// surfaces just enable `transparent`.
// ---------------------------------------------------------------------------
const _matCache = new Map();
function _makeMat(color, opts = {}) {
  const em = opts.emissive ?? "";
  const ei = opts.emissiveIntensity ?? "";
  const tr = opts.transparent ? 1 : 0;
  const op = opts.opacity ?? 1;
  const side = opts.side ?? "";
  const key = `${color}|${em}|${ei}|${tr}|${op}|${side}`;
  const cached = _matCache.get(key);
  if (cached) return cached;
  const args = { color };
  if (opts.emissive !== undefined) {
    args.emissive = opts.emissive;
    if (opts.emissiveIntensity !== undefined) {
      args.emissiveIntensity = opts.emissiveIntensity;
    }
  }
  if (opts.transparent) {
    args.transparent = true;
    args.opacity = opts.opacity ?? 0.55;
  }
  if (opts.side !== undefined) args.side = opts.side;
  const m = new THREE.MeshLambertMaterial(args);
  _matCache.set(key, m);
  return m;
}

// Turn an array of `[x, y]` points into a LatheGeometry by rotating the
// profile around the Y axis. Used for the Taj Mahal's onion dome, the minaret
// caps, and the lighthouse roof.
function _lathePoints(profile, segments = 16) {
  const pts = profile.map(([x, y]) => new THREE.Vector2(x, y));
  return new THREE.LatheGeometry(pts, segments);
}

// Per-kind geometry bucket. Each builder lazily populates its kind's bucket
// the first time it runs and reads from the cache on every subsequent spawn.
const _sharedByKind = new Map();
function _getShared(kind) {
  let s = _sharedByKind.get(kind);
  if (!s) {
    s = {};
    _sharedByKind.set(kind, s);
  }
  return s;
}

// Belt-and-suspenders: after a landmark is built, walk the tree and make sure
// nothing casts or receives shadows. Cheap; runs once per spawn.
function _stripShadows(group) {
  group.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = false;
      child.receiveShadow = false;
    }
  });
}

// ---------------------------------------------------------------------------
// Taj Mahal
//
// Square white marble platform + 4 corner minarets + central cubic mausoleum
// crowned by a bulbous onion dome with a gold finial. The onion dome is a
// LatheGeometry built from a 9-point profile that flares out, swells, and
// tapers back to a point.
// ---------------------------------------------------------------------------
function _buildTajMahal(opts) {
  const s = _getShared("taj_mahal");
  if (!s.platformGeo) {
    s.platformGeo = new THREE.BoxGeometry(40, 2.5, 40);
    s.centralBaseGeo = new THREE.BoxGeometry(20, 14, 20);
    s.neckGeo = new THREE.CylinderGeometry(6, 8, 4, 16);
    // 9-point onion profile: wide bulb, narrow neck, pointed top.
    s.domeGeo = _lathePoints(
      [
        [0.0, 0.0],
        [4.5, 0.0],
        [7.5, 2.0],
        [8.5, 5.0],
        [7.5, 8.5],
        [5.0, 11.0],
        [2.0, 13.0],
        [0.8, 14.5],
        [0.0, 15.5],
      ],
      18,
    );
    s.finialShaftGeo = new THREE.CylinderGeometry(0.25, 0.4, 3.5, 8);
    s.finialBallGeo = new THREE.SphereGeometry(0.7, 10, 6);
    s.finialSpikeGeo = new THREE.ConeGeometry(0.25, 1.6, 8);
    s.minaretBaseGeo = new THREE.BoxGeometry(4, 1.5, 4);
    s.minaretGeo = new THREE.CylinderGeometry(1.1, 1.4, 32, 12);
    // 6-point onion profile for the minaret caps.
    s.minaretCapGeo = _lathePoints(
      [
        [0.0, 0.0],
        [1.6, 0.0],
        [2.4, 1.0],
        [2.0, 2.4],
        [1.0, 3.3],
        [0.0, 4.2],
      ],
      14,
    );
    s.archGeo = new THREE.BoxGeometry(3.5, 7, 0.18);
  }

  const white = _makeMat(0xfaf9f6);
  const dark = _makeMat(opts.colorAccent ?? 0x2a2236);
  const gold = _makeMat(0xffd770);

  const g = new THREE.Group();

  const platform = new THREE.Mesh(s.platformGeo, white);
  platform.position.y = 1.25;
  g.add(platform);

  const cbase = new THREE.Mesh(s.centralBaseGeo, white);
  cbase.position.y = 9.5;
  g.add(cbase);

  // 4 "recessed" archways on each face of the central base (dark thin panels
  // sat flush against the white wall).
  const archConfigs = [
    { pos: [0, 5.5, 10.06], ry: 0 },
    { pos: [0, 5.5, -10.06], ry: Math.PI },
    { pos: [10.06, 5.5, 0], ry: -Math.PI / 2 },
    { pos: [-10.06, 5.5, 0], ry: Math.PI / 2 },
  ];
  archConfigs.forEach(({ pos, ry }) => {
    const arch = new THREE.Mesh(s.archGeo, dark);
    arch.position.set(...pos);
    arch.rotation.y = ry;
    g.add(arch);
  });

  const neck = new THREE.Mesh(s.neckGeo, white);
  neck.position.y = 18.5;
  g.add(neck);

  const dome = new THREE.Mesh(s.domeGeo, white);
  dome.position.y = 20.5;
  g.add(dome);

  const finialShaft = new THREE.Mesh(s.finialShaftGeo, gold);
  finialShaft.position.y = 36 + 1.75;
  g.add(finialShaft);
  const finialBall = new THREE.Mesh(s.finialBallGeo, gold);
  finialBall.position.y = 36 + 3.7;
  g.add(finialBall);
  const finialSpike = new THREE.Mesh(s.finialSpikeGeo, gold);
  finialSpike.position.y = 36 + 5.2;
  g.add(finialSpike);

  const mx = 18;
  [
    [mx, mx],
    [-mx, mx],
    [mx, -mx],
    [-mx, -mx],
  ].forEach(([x, z]) => {
    const mb = new THREE.Mesh(s.minaretBaseGeo, white);
    mb.position.set(x, 2.5 + 0.75, z);
    g.add(mb);
    const m = new THREE.Mesh(s.minaretGeo, white);
    m.position.set(x, 2.5 + 1.5 + 16, z);
    g.add(m);
    const cap = new THREE.Mesh(s.minaretCapGeo, white);
    cap.position.set(x, 2.5 + 1.5 + 32, z);
    g.add(cap);
  });

  return g;
}

// ---------------------------------------------------------------------------
// Eiffel Tower
//
// 4 main slanted iron legs from the wide base (corners at radius 11) up to a
// narrow waist (corners at radius 2) using `Quaternion.setFromUnitVectors` to
// orient each leg's local Y axis along the leg direction. Two observation
// decks + 4 base arch lintels + 4 mid-level cross-beams give the silhouette.
// ---------------------------------------------------------------------------
function _buildEiffel(opts) {
  const s = _getShared("eiffel_tower");
  if (!s.legGeo) {
    s.legGeo = new THREE.BoxGeometry(1.6, 80, 1.6);
    s.legGeo.translate(0, 40, 0);
    s.archLintelX = new THREE.BoxGeometry(22, 1.2, 1.0);
    s.archLintelZ = new THREE.BoxGeometry(1.0, 1.2, 22);
    s.midLintelX = new THREE.BoxGeometry(11, 0.6, 0.5);
    s.midLintelZ = new THREE.BoxGeometry(0.5, 0.6, 11);
    s.deck1Geo = new THREE.BoxGeometry(20, 0.6, 20);
    s.deck2Geo = new THREE.BoxGeometry(10, 0.5, 10);
    s.spireGeo = new THREE.CylinderGeometry(0.2, 0.7, 14, 8);
  }

  const iron = _makeMat(opts.colorAccent ?? 0x7a4a32);
  const g = new THREE.Group();

  const baseR = 11;
  const topR = 2;
  const legHeight = 78;
  const corners = [
    [baseR, baseR, topR, topR],
    [-baseR, baseR, -topR, topR],
    [baseR, -baseR, topR, -topR],
    [-baseR, -baseR, -topR, -topR],
  ];
  const upY = new THREE.Vector3(0, 1, 0);
  corners.forEach(([bx, bz, tx, tz]) => {
    const dir = new THREE.Vector3(tx - bx, legHeight, tz - bz).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(upY, dir);
    const leg = new THREE.Mesh(s.legGeo, iron);
    leg.position.set(bx, 0, bz);
    leg.quaternion.copy(q);
    g.add(leg);
  });

  // Base arches (lintels around the bottom forming the iconic 4-arch ring).
  const lintelY = 15;
  const baseLintels = [
    { geo: s.archLintelX, pos: [0, lintelY, baseR - 1] },
    { geo: s.archLintelX, pos: [0, lintelY, -(baseR - 1)] },
    { geo: s.archLintelZ, pos: [baseR - 1, lintelY, 0] },
    { geo: s.archLintelZ, pos: [-(baseR - 1), lintelY, 0] },
  ];
  baseLintels.forEach(({ geo, pos }) => {
    const m = new THREE.Mesh(geo, iron);
    m.position.set(...pos);
    g.add(m);
  });

  const deck1 = new THREE.Mesh(s.deck1Geo, iron);
  deck1.position.y = 19;
  g.add(deck1);

  // Mid-level cross-beams (~y=50 where legs are at radius ~5).
  const midY = 50;
  const midR = 5.2;
  const midLintels = [
    { geo: s.midLintelX, pos: [0, midY, midR] },
    { geo: s.midLintelX, pos: [0, midY, -midR] },
    { geo: s.midLintelZ, pos: [midR, midY, 0] },
    { geo: s.midLintelZ, pos: [-midR, midY, 0] },
  ];
  midLintels.forEach(({ geo, pos }) => {
    const m = new THREE.Mesh(geo, iron);
    m.position.set(...pos);
    g.add(m);
  });

  const deck2 = new THREE.Mesh(s.deck2Geo, iron);
  deck2.position.y = 52.25;
  g.add(deck2);

  const spire = new THREE.Mesh(s.spireGeo, iron);
  spire.position.y = 78 + 7;
  g.add(spire);

  return g;
}

// ---------------------------------------------------------------------------
// Statue of Liberty
//
// Octagonal stone pedestal (8-sided CylinderGeometry) + oxidized-copper figure
// made of cylinders for the robe and arms, a sphere for the head, 7 cones for
// the radiating crown, a box tablet, and an emissive cone torch flame.
// ---------------------------------------------------------------------------
function _buildStatueOfLiberty(opts) {
  const s = _getShared("statue_of_liberty");
  if (!s.pedestalGeo) {
    s.pedestalGeo = new THREE.CylinderGeometry(8, 10, 22, 8);
    s.pedestalBaseGeo = new THREE.CylinderGeometry(11, 11, 2, 8);
    s.legGeo = new THREE.CylinderGeometry(0.85, 0.85, 6, 8);
    s.torsoGeo = new THREE.CylinderGeometry(2.8, 3.4, 10, 12);
    s.headGeo = new THREE.SphereGeometry(1.6, 12, 10);
    s.armGeo = new THREE.CylinderGeometry(0.4, 0.4, 8, 8);
    s.shortArmGeo = new THREE.CylinderGeometry(0.4, 0.4, 6, 8);
    s.crownConeGeo = new THREE.ConeGeometry(0.35, 1.6, 6);
    s.tabletGeo = new THREE.BoxGeometry(2.0, 1.6, 0.4);
    s.torchShaftGeo = new THREE.CylinderGeometry(0.18, 0.22, 2.4, 8);
    s.flameGeo = new THREE.ConeGeometry(0.7, 1.8, 8);
  }

  const copper = _makeMat(0x4a9d7c);
  const stone = _makeMat(opts.colorAccent ?? 0x888c8e);
  const tabletCol = _makeMat(0xd9c89a);
  const flameMat = _makeMat(0xffea88, {
    emissive: 0xffd060,
    emissiveIntensity: 1.0,
  });

  const g = new THREE.Group();

  const pBase = new THREE.Mesh(s.pedestalBaseGeo, stone);
  pBase.position.y = 1;
  g.add(pBase);

  const pedestal = new THREE.Mesh(s.pedestalGeo, stone);
  pedestal.position.y = 2 + 11;
  g.add(pedestal);

  const leg1 = new THREE.Mesh(s.legGeo, copper);
  leg1.position.set(0.9, 24 + 3, 0);
  g.add(leg1);
  const leg2 = new THREE.Mesh(s.legGeo, copper);
  leg2.position.set(-0.9, 24 + 3, 0);
  g.add(leg2);

  const torso = new THREE.Mesh(s.torsoGeo, copper);
  torso.position.y = 35;
  g.add(torso);

  const head = new THREE.Mesh(s.headGeo, copper);
  head.position.y = 41.6;
  g.add(head);

  // 7 crown cones radiating around the top of the head.
  for (let i = 0; i < 7; i++) {
    const angle = (i / 7) * Math.PI * 2;
    const cone = new THREE.Mesh(s.crownConeGeo, copper);
    const ringR = 1.5;
    cone.position.set(Math.cos(angle) * ringR, 44, Math.sin(angle) * ringR);
    g.add(cone);
  }

  // Right arm raised holding the torch (straight up).
  const rArm = new THREE.Mesh(s.armGeo, copper);
  rArm.position.set(2.2, 42, 0);
  g.add(rArm);
  const torchShaft = new THREE.Mesh(s.torchShaftGeo, copper);
  torchShaft.position.set(2.2, 47.2, 0);
  g.add(torchShaft);
  const flame = new THREE.Mesh(s.flameGeo, flameMat);
  flame.position.set(2.2, 49.3, 0);
  g.add(flame);

  // Left arm angled down, holding the tablet.
  const lArm = new THREE.Mesh(s.shortArmGeo, copper);
  lArm.position.set(-2.6, 35, 1.2);
  lArm.rotation.x = -0.4;
  g.add(lArm);
  const t = new THREE.Mesh(s.tabletGeo, tabletCol);
  t.position.set(-2.6, 32.5, 3.1);
  t.rotation.x = -0.4;
  g.add(t);

  return g;
}

// ---------------------------------------------------------------------------
// Pyramid
//
// Square stone base + a 4-sided ConeGeometry pyramid + a small dark entrance
// recess on the south face.
// ---------------------------------------------------------------------------
function _buildPyramid(opts) {
  const s = _getShared("pyramid");
  if (!s.baseGeo) {
    s.baseGeo = new THREE.BoxGeometry(60, 2, 60);
    s.pyramidGeo = new THREE.ConeGeometry(35, 50, 4);
    s.entranceGeo = new THREE.BoxGeometry(4, 6, 0.5);
  }

  const sand = _makeMat(opts.colorAccent ?? 0xc8a566);
  const shadow = _makeMat(0x2b1d10);

  const g = new THREE.Group();

  const base = new THREE.Mesh(s.baseGeo, sand);
  base.position.y = 1;
  g.add(base);

  const pyramid = new THREE.Mesh(s.pyramidGeo, sand);
  pyramid.position.y = 27;
  // Rotate so the 4 flat faces of the pyramid face the cardinal directions.
  pyramid.rotation.y = Math.PI / 4;
  g.add(pyramid);

  const entrance = new THREE.Mesh(s.entranceGeo, shadow);
  entrance.position.set(0, 5, 30.1);
  g.add(entrance);

  return g;
}

// ---------------------------------------------------------------------------
// Stonehenge
//
// Ring of 8 chunky slate uprights at radius 14 + 5 horizontal lintel stones
// spanning consecutive uprights to suggest the classic trilithon look.
// ---------------------------------------------------------------------------
function _buildStonehenge(opts) {
  const s = _getShared("stonehenge");
  if (!s.uprightGeo) {
    s.uprightGeo = new THREE.BoxGeometry(2.6, 7, 1.4);
    s.lintelGeo = new THREE.BoxGeometry(6, 1.2, 1.6);
  }

  const slate = _makeMat(opts.colorAccent ?? 0x8a8580);
  const g = new THREE.Group();

  const count = 8;
  const ringR = 14;
  const angles = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    angles.push(angle);
    const x = Math.cos(angle) * ringR;
    const z = Math.sin(angle) * ringR;
    const up = new THREE.Mesh(s.uprightGeo, slate);
    up.position.set(x, 3.5, z);
    // Rotate each upright so its broad face points inward toward the centre.
    up.rotation.y = -angle + Math.PI / 2;
    g.add(up);
  }

  // 5 lintels capping 5 of the adjacent pairs.
  for (let i = 0; i < 5; i++) {
    const a = angles[i];
    const b = angles[i + 1];
    const midA = (a + b) / 2;
    const midX = Math.cos(midA) * ringR;
    const midZ = Math.sin(midA) * ringR;
    const lintel = new THREE.Mesh(s.lintelGeo, slate);
    lintel.position.set(midX, 7 + 0.6, midZ);
    lintel.rotation.y = -midA + Math.PI / 2;
    g.add(lintel);
  }

  return g;
}

// ---------------------------------------------------------------------------
// Big Ben
//
// Square stone tower with 4 white clock faces (thin cylinder discs laid flat
// against each wall) + 2 black hands per face whose geometries are
// pre-translated so they pivot from the centre of the clock + a pyramidal
// spire on top.
// ---------------------------------------------------------------------------
function _buildBigBen(opts) {
  const s = _getShared("big_ben");
  if (!s.baseGeo) {
    s.baseGeo = new THREE.BoxGeometry(10, 4, 10);
    s.towerGeo = new THREE.BoxGeometry(8, 60, 8);
    s.clockFaceGeo = new THREE.CylinderGeometry(2.5, 2.5, 0.3, 24);
    s.hourHandGeo = new THREE.BoxGeometry(0.22, 1.4, 0.05);
    // Shift so the BASE of the hand sits at origin → rotation pivots around
    // the clock centre instead of the hand's midpoint.
    s.hourHandGeo.translate(0, 0.7, 0);
    s.minuteHandGeo = new THREE.BoxGeometry(0.16, 2.0, 0.05);
    s.minuteHandGeo.translate(0, 1.0, 0);
    s.smallDomeGeo = new THREE.SphereGeometry(
      4,
      14,
      8,
      0,
      Math.PI * 2,
      0,
      Math.PI / 2,
    );
    s.spireGeo = new THREE.ConeGeometry(3.6, 10, 4);
  }

  const stone = _makeMat(opts.colorAccent ?? 0xc8a566);
  const white = _makeMat(0xfaf6e7);
  const black = _makeMat(0x0a0a10);

  const g = new THREE.Group();

  const base = new THREE.Mesh(s.baseGeo, stone);
  base.position.y = 2;
  g.add(base);

  const tower = new THREE.Mesh(s.towerGeo, stone);
  tower.position.y = 4 + 30;
  g.add(tower);

  // Helper: build a clock face that lives on a plane perpendicular to +Z.
  // The face cylinder is rotated π/2 around X so its disc plane is XY (axis
  // along Z). Hands stay un-rotated so they sit flat on the face.
  const buildFace = (hourAngle, minuteAngle) => {
    const sub = new THREE.Group();
    const face = new THREE.Mesh(s.clockFaceGeo, white);
    face.rotation.x = Math.PI / 2;
    sub.add(face);
    const hh = new THREE.Mesh(s.hourHandGeo, black);
    hh.position.z = 0.2;
    hh.rotation.z = hourAngle;
    sub.add(hh);
    const mh = new THREE.Mesh(s.minuteHandGeo, black);
    mh.position.z = 0.22;
    mh.rotation.z = minuteAngle;
    sub.add(mh);
    return sub;
  };

  const clockY = 50;
  const tHalf = 4;
  // +Z face
  const f1 = buildFace(0.4, -1.0);
  f1.position.set(0, clockY, tHalf + 0.05);
  g.add(f1);
  // -Z face (sub-group rotated 180° around Y)
  const f2 = buildFace(0.6, -0.8);
  f2.position.set(0, clockY, -tHalf - 0.05);
  f2.rotation.y = Math.PI;
  g.add(f2);
  // +X face
  const f3 = buildFace(0.5, -1.1);
  f3.position.set(tHalf + 0.05, clockY, 0);
  f3.rotation.y = -Math.PI / 2;
  g.add(f3);
  // -X face
  const f4 = buildFace(0.3, -0.9);
  f4.position.set(-tHalf - 0.05, clockY, 0);
  f4.rotation.y = Math.PI / 2;
  g.add(f4);

  const dome = new THREE.Mesh(s.smallDomeGeo, stone);
  dome.position.y = 64;
  g.add(dome);

  const spire = new THREE.Mesh(s.spireGeo, stone);
  spire.position.y = 64 + 5;
  spire.rotation.y = Math.PI / 4;
  g.add(spire);

  return g;
}

// ---------------------------------------------------------------------------
// Skyscraper
//
// Tall glass-blue core + 11 horizontal "floor bands" that wrap the core
// (alternating darker and lighter to suggest stacked glass-window strips) +
// antenna spire on top. The core itself carries a soft emissive blue so it
// reads as glowing windows in low light.
// ---------------------------------------------------------------------------
function _buildSkyscraper(opts) {
  const s = _getShared("skyscraper");
  if (!s.coreGeo) {
    s.coreGeo = new THREE.BoxGeometry(18, 110, 18);
    s.bandGeo = new THREE.BoxGeometry(18.4, 1.2, 18.4);
    s.topPadGeo = new THREE.BoxGeometry(14, 2, 14);
    s.antennaGeo = new THREE.CylinderGeometry(0.25, 0.5, 8, 8);
  }

  const blue = _makeMat(opts.colorAccent ?? 0x88aaff, {
    emissive: 0x2a4880,
    emissiveIntensity: 0.25,
  });
  const dark = _makeMat(0x101820);
  const lite = _makeMat(0xb8d4ff, {
    emissive: 0x6c80a0,
    emissiveIntensity: 0.35,
  });
  const antenna = _makeMat(0xbababf);

  const g = new THREE.Group();

  const core = new THREE.Mesh(s.coreGeo, blue);
  core.position.y = 55;
  g.add(core);

  const top = new THREE.Mesh(s.topPadGeo, blue);
  top.position.y = 110 + 1;
  g.add(top);

  // 11 alternating bands wrapping the core.
  const numBands = 11;
  const startY = 6;
  const endY = 104;
  const step = (endY - startY) / (numBands - 1);
  for (let i = 0; i < numBands; i++) {
    const mat = i % 2 === 0 ? dark : lite;
    const band = new THREE.Mesh(s.bandGeo, mat);
    band.position.y = startY + i * step;
    g.add(band);
  }

  const ant = new THREE.Mesh(s.antennaGeo, antenna);
  ant.position.y = 110 + 2 + 4;
  g.add(ant);

  return g;
}

// ---------------------------------------------------------------------------
// Lighthouse
//
// Stone foundation + 6 alternating red/white stripe cylinders forming the
// striped tower + a transparent glass lantern room + an emissive lamp inside +
// a bulbous red lathe-built roof + finial.
// ---------------------------------------------------------------------------
function _buildLighthouse(opts) {
  const s = _getShared("lighthouse");
  if (!s.baseGeo) {
    s.baseGeo = new THREE.CylinderGeometry(4, 4.5, 2, 16);
    s.bandGeo = new THREE.CylinderGeometry(2.4, 2.6, 3, 16);
    s.glassGeo = new THREE.CylinderGeometry(2.7, 2.7, 2.5, 16);
    s.lampGeo = new THREE.CylinderGeometry(1.3, 1.3, 1.6, 12);
    // 6-point lathe profile for the bulbous red cap.
    s.roofGeo = _lathePoints(
      [
        [0.0, 0.0],
        [3.0, 0.0],
        [2.5, 1.0],
        [1.5, 2.0],
        [0.5, 2.8],
        [0.0, 3.4],
      ],
      14,
    );
    s.finialGeo = new THREE.ConeGeometry(0.25, 1.5, 6);
  }

  const red = _makeMat(opts.colorAccent ?? 0xd02e2e);
  const white = _makeMat(0xfaf8f5);
  const stone = _makeMat(0x6e6863);
  const glass = _makeMat(0x222a40, {
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
  });
  const lampMat = _makeMat(0xffea88, {
    emissive: 0xffd060,
    emissiveIntensity: 1.2,
  });
  const black = _makeMat(0x0a0a14);

  const g = new THREE.Group();

  const base = new THREE.Mesh(s.baseGeo, stone);
  base.position.y = 1;
  g.add(base);

  const numBands = 6;
  let y = 2;
  for (let i = 0; i < numBands; i++) {
    const mat = i % 2 === 0 ? white : red;
    const band = new THREE.Mesh(s.bandGeo, mat);
    band.position.y = y + 1.5;
    g.add(band);
    y += 3;
  }

  const glassMesh = new THREE.Mesh(s.glassGeo, glass);
  glassMesh.position.y = y + 1.25;
  g.add(glassMesh);

  const lamp = new THREE.Mesh(s.lampGeo, lampMat);
  lamp.position.y = y + 1.25;
  g.add(lamp);

  const roof = new THREE.Mesh(s.roofGeo, red);
  roof.position.y = y + 2.5;
  g.add(roof);

  const finial = new THREE.Mesh(s.finialGeo, black);
  finial.position.y = y + 2.5 + 3.4 + 0.75;
  g.add(finial);

  return g;
}

// ---------------------------------------------------------------------------
// Windmill
//
// Whitewashed conical body + brown conical roof + brown trim band + a
// front-facing hub with 4 static sails at 0/90/180/270°. Sail geometry is
// pre-translated so each sail's BASE is at the hub origin (so the rotation
// fans them out around the hub).
// ---------------------------------------------------------------------------
function _buildWindmill(opts) {
  const s = _getShared("windmill");
  if (!s.bodyGeo) {
    s.bodyGeo = new THREE.CylinderGeometry(2.5, 3.5, 12, 16);
    s.trimGeo = new THREE.CylinderGeometry(3.6, 3.6, 0.8, 16);
    s.roofGeo = new THREE.ConeGeometry(3.0, 3.5, 16);
    s.hubGeo = new THREE.CylinderGeometry(0.5, 0.5, 1.2, 10);
    s.sailGeo = new THREE.BoxGeometry(0.6, 6.0, 0.2);
    s.sailGeo.translate(0, 3.0, 0);
    s.doorGeo = new THREE.BoxGeometry(1.6, 2.5, 0.2);
  }

  const white = _makeMat(opts.colorAccent ?? 0xefe8d6);
  const brown = _makeMat(0x6b4a2b);
  const g = new THREE.Group();

  const body = new THREE.Mesh(s.bodyGeo, white);
  body.position.y = 6;
  g.add(body);

  const trim = new THREE.Mesh(s.trimGeo, brown);
  trim.position.y = 1.5;
  g.add(trim);

  const roof = new THREE.Mesh(s.roofGeo, brown);
  roof.position.y = 12 + 1.75;
  g.add(roof);

  const door = new THREE.Mesh(s.doorGeo, brown);
  door.position.set(0, 1.55, 2.6);
  g.add(door);

  const hubY = 9;
  const hubZ = 2.5;
  const hub = new THREE.Mesh(s.hubGeo, brown);
  hub.position.set(0, hubY, hubZ);
  // Hub axis points along +Z (forward) so the cylinder face is the front disc.
  hub.rotation.x = Math.PI / 2;
  g.add(hub);

  // 4 sails radiating from the hub. The sail group sits just in front of the
  // hub so the sails are visible from the front of the windmill.
  const sailsGroup = new THREE.Group();
  sailsGroup.position.set(0, hubY, hubZ + 0.3);
  for (let i = 0; i < 4; i++) {
    const sail = new THREE.Mesh(s.sailGeo, brown);
    sail.rotation.z = (i / 4) * Math.PI * 2;
    sailsGroup.add(sail);
  }
  g.add(sailsGroup);

  return g;
}

// ---------------------------------------------------------------------------
// Obelisk
//
// Square sandstone base + tall square shaft + a 4-sided pyramidal cap + 4
// dark "hieroglyph" stripes on the front face of the shaft.
// ---------------------------------------------------------------------------
function _buildObelisk(opts) {
  const s = _getShared("obelisk");
  if (!s.baseGeo) {
    s.baseGeo = new THREE.BoxGeometry(4.5, 1, 4.5);
    s.shaftGeo = new THREE.BoxGeometry(2, 22, 2);
    s.tipGeo = new THREE.ConeGeometry(1.5, 3, 4);
    s.glyphGeo = new THREE.BoxGeometry(2.05, 0.6, 0.08);
  }

  const sand = _makeMat(opts.colorAccent ?? 0xc8a566);
  const dark = _makeMat(0x4a3826);

  const g = new THREE.Group();

  const base = new THREE.Mesh(s.baseGeo, sand);
  base.position.y = 0.5;
  g.add(base);

  const shaft = new THREE.Mesh(s.shaftGeo, sand);
  shaft.position.y = 1 + 11;
  g.add(shaft);

  for (let i = 0; i < 4; i++) {
    const y = 4 + i * 4;
    const glyph = new THREE.Mesh(s.glyphGeo, dark);
    glyph.position.set(0, y, 1.01);
    g.add(glyph);
  }

  const tip = new THREE.Mesh(s.tipGeo, sand);
  tip.position.y = 1 + 22 + 1.5;
  tip.rotation.y = Math.PI / 4;
  g.add(tip);

  return g;
}

// ---------------------------------------------------------------------------
// Builder dispatch table
// ---------------------------------------------------------------------------
const _BUILDERS = {
  taj_mahal: _buildTajMahal,
  eiffel_tower: _buildEiffel,
  statue_of_liberty: _buildStatueOfLiberty,
  pyramid: _buildPyramid,
  stonehenge: _buildStonehenge,
  big_ben: _buildBigBen,
  skyscraper: _buildSkyscraper,
  lighthouse: _buildLighthouse,
  windmill: _buildWindmill,
  obelisk: _buildObelisk,
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Fuzzy-match a kind name. Accepts pretty names ("Taj Mahal"), snake_case
 * ("taj_mahal"), case-insensitive variants ("TAJ_MAHAL"), partial substrings
 * ("taj", "eiffel"), and a few common nicknames.
 *
 * @param {string} name
 * @returns {string | null} canonical kind, or null if no match
 */
export function resolveKind(name) {
  if (!name || typeof name !== "string") return null;
  let n = name.toLowerCase().trim();
  n = n.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!n) return null;
  if (KINDS.includes(n)) return n;
  const stripped = n.replace(/^(a|an|the)_/, "");
  if (KINDS.includes(stripped)) return stripped;
  // Substring match against canonical names ("eiffel" → "eiffel_tower",
  // "spawn a taj mahal" → "taj_mahal").
  for (const k of KINDS) {
    if (k === n || k.includes(n) || n.includes(k)) return k;
  }
  // Common nicknames / partial words.
  const aliases = {
    taj: "taj_mahal",
    mahal: "taj_mahal",
    eiffel: "eiffel_tower",
    paris: "eiffel_tower",
    liberty: "statue_of_liberty",
    statue: "statue_of_liberty",
    pyramids: "pyramid",
    giza: "pyramid",
    ben: "big_ben",
    bigben: "big_ben",
    london: "big_ben",
    clock: "big_ben",
    henge: "stonehenge",
    stones: "stonehenge",
    tower: "skyscraper",
    skyrise: "skyscraper",
    lamp: "lighthouse",
    beacon: "lighthouse",
    mill: "windmill",
    pillar: "obelisk",
  };
  for (const key of Object.keys(aliases)) {
    if (n.includes(key)) return aliases[key];
  }
  return null;
}

/**
 * Spawn a landmark, add it to the scene, and return a small handle.
 *
 * @param {THREE.Scene} scene
 * @param {string} kind  — one of KINDS (case-insensitive; pretty names ok)
 * @param {object} opts
 *   - x, z {number}     world position (default 0, 0)
 *   - heading {number}  yaw radians (default 0)
 *   - scale {number}    uniform scale (default 1)
 *   - colorAccent {number} optional accent color override (hex)
 * @returns {{ group: THREE.Group, kind: string, dispose: () => void } | null}
 */
export function spawnLandmark(scene, kind, opts = {}) {
  const resolved = resolveKind(kind);
  if (!resolved) {
    console.warn(`[landmarks] spawnLandmark: unknown kind "${kind}"`);
    return null;
  }
  const builder = _BUILDERS[resolved];
  if (!builder) {
    console.warn(`[landmarks] spawnLandmark: no builder for "${resolved}"`);
    return null;
  }

  let group;
  try {
    group = builder(opts);
  } catch (e) {
    console.warn(`[landmarks] spawnLandmark: build failed for "${resolved}"`, e);
    return null;
  }

  const x = opts.x ?? 0;
  const z = opts.z ?? 0;
  const heading = opts.heading ?? 0;
  const scale = opts.scale ?? 1;

  group.position.set(x, 0, z);
  group.rotation.y = heading;
  if (scale !== 1) group.scale.setScalar(scale);
  group.name = `landmark_${resolved}`;

  _stripShadows(group);

  scene.add(group);

  return {
    group,
    kind: resolved,
    dispose() {
      if (group.parent) group.parent.remove(group);
    },
  };
}
