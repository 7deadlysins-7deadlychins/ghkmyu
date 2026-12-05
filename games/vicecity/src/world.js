/**
 * world.js - Procedural city generator.
 *
 * Builds the block/road grid, the sunset sky + animated ocean shaders, beach,
 * lighting/shadows, and the shared-singleton geometry/material pools (windows,
 * roads, palms, lamps, neon signs) that keep the scene cheap. Everything here
 * is generated in-browser with no asset files.
 */
import * as THREE from "three";
import { makeRng, pick, rand, randInt, clamp, TAU } from "./utils.js";

// ---------- Tunables ----------
export const CITY = {
  blockSize: 60,        // metres per block (building area)
  roadWidth: 14,        // metres of road between blocks
  gridSize: 5,          // NxN blocks; smaller = much fewer draw calls
  worldHalf: 0,         // computed
  beachStart: 0,        // computed (z >= beachStart is beach/sea)
};
CITY.cell = CITY.blockSize + CITY.roadWidth;
CITY.worldHalf = (CITY.gridSize * CITY.cell) / 2;
CITY.beachStart = CITY.worldHalf - CITY.roadWidth * 0.5;

// Vice City palette
const BLDG_COLORS = [
  0xff85b6, // pink
  0xff5fa2, // hot pink
  0xffc1d6, // pale pink
  0xa3e5ff, // baby blue
  0x6cdde0, // teal
  0xfff2c2, // cream
  0xffd28a, // peach
  0xc9aaff, // lavender
  0xffffff, // white
  0xb8f0d0, // mint
];

const NEON_COLORS = [0xff3ea5, 0x20e9ff, 0xff8a3d, 0xffe85c, 0xb24bff];

// Helpers ------------------------------------------------
function makeWindowsTexture(rng, color = 0xffffaa, density = 0.6) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext("2d");
  // wall
  const wallCol = `#${new THREE.Color(color).multiplyScalar(0.35).getHexString()}`;
  ctx.fillStyle = wallCol;
  ctx.fillRect(0, 0, c.width, c.height);
  // floors / windows grid
  const cols = 5;
  const rows = 10;
  const pad = 3;
  const cellW = (c.width - pad * 2) / cols;
  const cellH = (c.height - pad * 2) / rows;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const on = rng() < density;
      const wx = pad + x * cellW + 1.5;
      const wy = pad + y * cellH + 1.5;
      const ww = cellW - 3;
      const wh = cellH - 3;
      if (on) {
        const tint = 0.7 + rng() * 0.3;
        ctx.fillStyle = `rgba(${255 * tint},${230 * tint},${140 * tint}, 0.95)`;
        ctx.fillRect(wx, wy, ww, wh);
        // little highlight
        ctx.fillStyle = "rgba(255,255,255,0.18)";
        ctx.fillRect(wx, wy, ww, 2);
      } else {
        ctx.fillStyle = "rgba(20, 10, 30, 0.9)";
        ctx.fillRect(wx, wy, ww, wh);
      }
    }
  }
  // top banding
  ctx.fillStyle = "rgba(255,255,255,0.10)";
  for (let i = 0; i < 4; i++) ctx.fillRect(0, i * 8, c.width, 2);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function makeRoadTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#1a1a22";
  ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 400; i++) {
    const x = Math.random() * 128;
    const y = Math.random() * 128;
    const a = 0.05 + Math.random() * 0.12;
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fillRect(x, y, 1, 1);
  }
  ctx.fillStyle = "#ffd34a";
  ctx.fillRect(60, 0, 2, 128);
  ctx.fillRect(66, 0, 2, 128);
  ctx.fillStyle = "#ffffff";
  for (let y = 0; y < 128; y += 14) ctx.fillRect(20, y, 2, 8);
  for (let y = 7; y < 128; y += 14) ctx.fillRect(106, y, 2, 8);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function makeSidewalkTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#cfc7be";
  ctx.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 80; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.03 + Math.random() * 0.07})`;
    ctx.fillRect(Math.random() * 64, Math.random() * 64, 1, 1);
  }
  ctx.strokeStyle = "rgba(60,55,50,0.5)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 64; i += 16) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(64, i);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 64);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 2;
  return tex;
}

function makeSandTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#e8d199";
  ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 700; i++) {
    const a = 0.05 + Math.random() * 0.15;
    ctx.fillStyle = Math.random() < 0.5
      ? `rgba(255,235,180,${a})`
      : `rgba(150,110,60,${a})`;
    ctx.fillRect(Math.random() * 128, Math.random() * 128, 1, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 2;
  return tex;
}

// ------------- Sky --------------
function makeSky(scene) {
  // 20×10 segments is more than enough for a procedural gradient sphere.
  const skyGeo = new THREE.SphereGeometry(1500, 20, 10);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      topColor: { value: new THREE.Color(0x1a0640) },
      midColor: { value: new THREE.Color(0xb24bff) },
      horizonColor: { value: new THREE.Color(0xff8a3d) },
      sunColor: { value: new THREE.Color(0xfff2c2) },
      sunDir: { value: new THREE.Vector3(0.2, 0.05, -1).normalize() },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main(){
        vec4 wp = modelMatrix * vec4(position,1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor, midColor, horizonColor, sunColor, sunDir;
      varying vec3 vWorldPos;
      void main(){
        vec3 dir = normalize(vWorldPos);
        float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
        // three-stop gradient
        vec3 col = mix(horizonColor, midColor, smoothstep(0.45, 0.7, h));
        col = mix(col, topColor, smoothstep(0.75, 1.0, h));
        // sun glow
        float sd = max(dot(dir, normalize(sunDir)), 0.0);
        float glow = pow(sd, 24.0) * 0.7 + pow(sd, 200.0) * 1.2;
        col += sunColor * glow;
        // subtle banding for that vaporwave look
        float band = sin(h * 60.0) * 0.025 * smoothstep(0.45, 0.7, h);
        col += band;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.name = "sky";
  scene.add(sky);
  return sky;
}

// ------------- Ocean (animated) --------------
function makeOcean(scene) {
  const size = 4000;
  // 24x24 segments are plenty for the wave displacement.
  const geo = new THREE.PlaneGeometry(size, size, 24, 24);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      uColor1: { value: new THREE.Color(0x3a1d6e) },
      uColor2: { value: new THREE.Color(0xff5fa2) },
      uSunDir: { value: new THREE.Vector3(0.2, 0.05, -1).normalize() },
    },
    vertexShader: `
      uniform float uTime;
      varying vec3 vPos;
      varying vec3 vNormal;
      void main(){
        vec3 p = position;
        float w1 = sin(p.x*0.05 + uTime*0.6) * 0.4;
        float w2 = sin(p.z*0.08 + uTime*0.9) * 0.3;
        float w3 = sin((p.x+p.z)*0.03 + uTime*1.3) * 0.5;
        p.y += w1 + w2 + w3;
        vPos = p;
        vec3 n = normalize(vec3(-(cos(p.x*0.05 + uTime*0.6)*0.4*0.05), 1.0, -(cos(p.z*0.08 + uTime*0.9)*0.3*0.08)));
        vNormal = n;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor1, uColor2, uSunDir;
      varying vec3 vPos;
      varying vec3 vNormal;
      void main(){
        float t = clamp(vPos.y*0.6 + 0.5, 0.0, 1.0);
        vec3 col = mix(uColor1, uColor2, t*0.6);
        float spec = pow(max(dot(normalize(vNormal), normalize(uSunDir)), 0.0), 24.0);
        col += vec3(1.0, 0.85, 0.7) * spec * 0.6;
        // shimmer
        float sh = sin(vPos.x*0.4 + vPos.z*0.3)*0.5 + 0.5;
        col += vec3(1.0, 0.6, 0.9) * sh * 0.05;
        gl_FragColor = vec4(col, 0.94);
      }
    `,
  });
  const ocean = new THREE.Mesh(geo, mat);
  ocean.position.set(0, -0.4, CITY.beachStart + size / 2 + 30);
  ocean.name = "ocean";
  scene.add(ocean);
  return ocean;
}

// ------------- Beach plane --------------
function makeBeach(scene) {
  const beachWidth = CITY.gridSize * CITY.cell + 200;
  const beachDepth = 60;
  const geo = new THREE.PlaneGeometry(beachWidth, beachDepth, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const tex = makeSandTexture();
  tex.repeat.set(beachWidth / 12, beachDepth / 12);
  const mat = new THREE.MeshLambertMaterial({ map: tex });
  const beach = new THREE.Mesh(geo, mat);
  beach.position.set(0, 0.02, CITY.beachStart + beachDepth / 2);
  beach.receiveShadow = true;
  scene.add(beach);
}

// ------------- Ground / Roads / Sidewalks --------------
function makeGround(scene, layout) {
  // Whole world flat green-grey
  const groundSize = CITY.gridSize * CITY.cell + 200;
  const groundGeo = new THREE.PlaneGeometry(groundSize, groundSize, 1, 1);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new THREE.MeshLambertMaterial({ color: 0x4a4448 });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.receiveShadow = true;
  ground.position.y = -0.05;
  scene.add(ground);

  const roadTex = makeRoadTexture();
  const swTex = makeSidewalkTexture();

  // Shared sidewalk material (used by every block).
  const sidewalkMat = new THREE.MeshLambertMaterial({ map: swTex });

  const roadGroup = new THREE.Group();
  roadGroup.name = "roads";
  scene.add(roadGroup);

  const worldEdge = CITY.worldHalf;
  const worldFullSize = CITY.gridSize * CITY.cell + CITY.roadWidth;

  // Use only TWO road textures total (one rotated, one not) and TWO materials.
  const hTex = roadTex.clone();
  hTex.wrapS = hTex.wrapT = THREE.RepeatWrapping;
  hTex.center.set(0.5, 0.5);
  hTex.rotation = Math.PI / 2;
  hTex.repeat.set(worldFullSize / CITY.roadWidth, 1);
  hTex.needsUpdate = true;
  const hMat = new THREE.MeshLambertMaterial({ map: hTex });

  const vTex = roadTex.clone();
  vTex.wrapS = vTex.wrapT = THREE.RepeatWrapping;
  vTex.repeat.set(1, worldFullSize / CITY.roadWidth);
  vTex.needsUpdate = true;
  const vMat = new THREE.MeshLambertMaterial({ map: vTex });

  // SHARED plane geometries — every horizontal road uses the same geo, etc.
  const hGeo = new THREE.PlaneGeometry(worldFullSize, CITY.roadWidth, 1, 1);
  hGeo.rotateX(-Math.PI / 2);
  const vGeo = new THREE.PlaneGeometry(CITY.roadWidth, worldFullSize, 1, 1);
  vGeo.rotateX(-Math.PI / 2);

  // Horizontal roads (run along X, vary in Z).
  for (let r = 0; r <= CITY.gridSize; r++) {
    const z = -worldEdge + r * CITY.cell;
    if (z >= CITY.beachStart - CITY.roadWidth / 2) continue; // don't pave the beach
    const m = new THREE.Mesh(hGeo, hMat);
    m.position.set(0, 0.01, z);
    m.receiveShadow = true;
    roadGroup.add(m);
  }

  // Vertical roads (run along Z, vary in X).
  for (let c = 0; c <= CITY.gridSize; c++) {
    const x = -worldEdge + c * CITY.cell;
    const m = new THREE.Mesh(vGeo, vMat);
    m.position.set(x, 0.012, 0);
    m.receiveShadow = true;
    roadGroup.add(m);
  }

  // Sidewalks: share one material across all blocks (cheap), one geometry too.
  const sidewalkW = 2.2;
  const sidewalkGroup = new THREE.Group();
  sidewalkGroup.name = "sidewalks";
  scene.add(sidewalkGroup);

  const ringGeo = new THREE.PlaneGeometry(
    CITY.blockSize + sidewalkW * 2,
    CITY.blockSize + sidewalkW * 2
  );
  ringGeo.rotateX(-Math.PI / 2);
  // Configure the shared texture's repeat once.
  swTex.wrapS = swTex.wrapT = THREE.RepeatWrapping;
  swTex.repeat.set(
    (CITY.blockSize + sidewalkW * 2) / 4,
    (CITY.blockSize + sidewalkW * 2) / 4
  );
  swTex.needsUpdate = true;

  layout.blocks.forEach((b) => {
    const m = new THREE.Mesh(ringGeo, sidewalkMat);
    m.position.set(b.cx, 0.06, b.cz);
    m.receiveShadow = true;
    sidewalkGroup.add(m);
  });
}

// ------------- Buildings ---------------
function makeBuildings(scene, layout, rng, obstacles) {
  const group = new THREE.Group();
  group.name = "buildings";
  scene.add(group);

  const neonGroup = new THREE.Group();
  neonGroup.name = "neons";
  scene.add(neonGroup);

  // Pre-make a small palette of SHARED side materials and SHARED wall materials.
  // Previously every building cloned its own canvas texture (very expensive on GPU
  // memory and shader switches). Sharing keeps draw-call cost low.
  const windowTextures = [
    makeWindowsTexture(rng, 0xffd97a, 0.6),
    makeWindowsTexture(rng, 0xa3e5ff, 0.55),
    makeWindowsTexture(rng, 0xff8ad6, 0.55),
    makeWindowsTexture(rng, 0xffffff, 0.5),
  ];
  const sharedSideMats = windowTextures.map(
    (tex) =>
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        map: tex,
        emissive: 0xffcc88,
        emissiveMap: tex,
        emissiveIntensity: 0.45,
      })
  );
  const sharedWallMats = BLDG_COLORS.map(
    (color) => new THREE.MeshLambertMaterial({ color })
  );
  const sharedCorniceMats = BLDG_COLORS.map(
    (color) => new THREE.MeshLambertMaterial({ color })
  );
  const sharedRoofMat = new THREE.MeshLambertMaterial({ color: 0x6c6c70 });

  layout.blocks.forEach((b) => {
    // each block has 1-4 buildings; do a sub-grid 2x2
    const sub = 2;
    const innerSize = CITY.blockSize - 4;
    const cellSize = innerSize / sub;
    for (let i = 0; i < sub; i++) {
      for (let j = 0; j < sub; j++) {
        if (rng() < 0.18) continue; // sometimes empty lot
        const cx = b.cx - innerSize / 2 + cellSize * (i + 0.5);
        const cz = b.cz - innerSize / 2 + cellSize * (j + 0.5);
        const w = cellSize * (0.7 + rng() * 0.25);
        const d = cellSize * (0.7 + rng() * 0.25);
        const isShort = rng() < 0.4;
        const h = isShort ? rand(6, 14) : rand(20, 60);

        const sideMat = pick(sharedSideMats);
        const wallMat = pick(sharedWallMats);

        // top/bottom + 4 sides: order in BoxGeometry materials = [px, nx, py, ny, pz, nz]
        const mats = [sideMat, sideMat, wallMat, wallMat, sideMat, sideMat];
        const geo = new THREE.BoxGeometry(w, h, d);
        const m = new THREE.Mesh(geo, mats);
        m.position.set(cx, h / 2, cz);
        m.castShadow = true;
        m.receiveShadow = false; // floors already receive; not casting onto own walls saves a lot
        group.add(m);

        // Cornice (re-uses shared material)
        if (rng() < 0.5) {
          const c = new THREE.Mesh(
            new THREE.BoxGeometry(w * 1.05, 0.8, d * 1.05),
            pick(sharedCorniceMats)
          );
          c.position.set(cx, h + 0.4, cz);
          group.add(c);
        }

        // Rooftop AC unit (uses shared material, no shadow)
        if (rng() < 0.3) {
          const rGeo = new THREE.BoxGeometry(w * 0.35, rand(1.5, 3.5), d * 0.35);
          const r = new THREE.Mesh(rGeo, sharedRoofMat);
          r.position.set(cx + (rng() - 0.5) * w * 0.3, h + rGeo.parameters.height / 2, cz + (rng() - 0.5) * d * 0.3);
          group.add(r);
        }

        // Add to obstacles (AABB + a reference to the actual mesh so the live
        // AI Game Master can recolor / mutate it at runtime).
        obstacles.push({
          x: cx,
          z: cz,
          hw: w / 2,
          hd: d / 2,
          h,
          mesh: m,
        });

        // Neon sign sometimes on tallish buildings
        if (h > 25 && rng() < 0.55) {
          const neonCol = pick(NEON_COLORS);
          const neonH = 3 + rng() * 3;
          const neonW = w * (0.5 + rng() * 0.45);
          const sign = makeNeonSign(neonW, neonH, neonCol);
          // attach on a side face
          const side = randInt(0, 3);
          const yMid = h * (0.55 + rng() * 0.3);
          if (side === 0) {
            sign.position.set(cx, yMid, cz + d / 2 + 0.1);
            sign.rotation.y = 0;
          } else if (side === 1) {
            sign.position.set(cx, yMid, cz - d / 2 - 0.1);
            sign.rotation.y = Math.PI;
          } else if (side === 2) {
            sign.position.set(cx + w / 2 + 0.1, yMid, cz);
            sign.rotation.y = -Math.PI / 2;
          } else {
            sign.position.set(cx - w / 2 - 0.1, yMid, cz);
            sign.rotation.y = Math.PI / 2;
          }
          neonGroup.add(sign);
        }
      }
    }
  });
}

// Neon-sign material singletons per color so all signs of one hue share materials.
const _neonGlowMats = new Map();
const _neonHaloMats = new Map();
let _neonBackMat = null;
function getNeonMats(hex) {
  if (!_neonBackMat) {
    _neonBackMat = new THREE.MeshLambertMaterial({ color: 0x0a0a14 });
  }
  if (!_neonGlowMats.has(hex)) {
    _neonGlowMats.set(hex, new THREE.MeshBasicMaterial({ color: hex, toneMapped: false }));
  }
  if (!_neonHaloMats.has(hex)) {
    _neonHaloMats.set(
      hex,
      new THREE.MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity: 0.18,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
  }
  return {
    back: _neonBackMat,
    glow: _neonGlowMats.get(hex),
    halo: _neonHaloMats.get(hex),
  };
}

function makeNeonSign(w, h, hex) {
  const g = new THREE.Group();
  const m = getNeonMats(hex);
  const back = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m.back);
  g.add(back);
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.95, h * 0.55), m.glow);
  glow.position.z = 0.02;
  g.add(glow);
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.4, h * 1.4), m.halo);
  halo.position.z = 0.01;
  g.add(halo);
  return g;
}

// ------------- Palm trees ---------------
// Palms share geometries/materials across instances to slash draw calls.
let _palmShared = null;
function getPalmShared() {
  if (_palmShared) return _palmShared;
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.2, 1.5, 0.1),
    new THREE.Vector3(-0.1, 3.0, 0.05),
    new THREE.Vector3(0.15, 4.5, -0.05),
    new THREE.Vector3(0, 6.0, 0),
  ]);
  _palmShared = {
    trunkGeo: new THREE.TubeGeometry(curve, 8, 0.18, 6, false),
    trunkMat: new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 0.95 }),
    leafGeo: new THREE.PlaneGeometry(2.6, 0.5),
    leafMat: new THREE.MeshStandardMaterial({
      color: 0x2dbf6c,
      roughness: 0.8,
      side: THREE.DoubleSide,
    }),
    coconutGeo: new THREE.SphereGeometry(0.18, 6, 5),
    coconutMat: new THREE.MeshStandardMaterial({ color: 0x4a2c1a, roughness: 0.9 }),
  };
  return _palmShared;
}

function makePalm() {
  const s = getPalmShared();
  const g = new THREE.Group();
  g.add(new THREE.Mesh(s.trunkGeo, s.trunkMat));
  const leafCount = 7;
  for (let i = 0; i < leafCount; i++) {
    const leaf = new THREE.Mesh(s.leafGeo, s.leafMat);
    const angle = (i / leafCount) * TAU;
    leaf.position.set(Math.cos(angle) * 0.7, 6.0, Math.sin(angle) * 0.7);
    leaf.rotation.y = -angle;
    leaf.rotation.z = -0.45 - Math.random() * 0.15;
    g.add(leaf);
  }
  const coconut = new THREE.Mesh(s.coconutGeo, s.coconutMat);
  coconut.position.set(0, 5.8, 0);
  g.add(coconut);
  return g;
}

function scatterPalms(scene, layout, rng) {
  const group = new THREE.Group();
  group.name = "palms";
  scene.add(group);

  // Along block edges (sidewalks)
  layout.blocks.forEach((b) => {
    const positions = [
      [b.cx - CITY.blockSize / 2 - 1.2, b.cz - CITY.blockSize / 2 - 1.2],
      [b.cx + CITY.blockSize / 2 + 1.2, b.cz - CITY.blockSize / 2 - 1.2],
      [b.cx - CITY.blockSize / 2 - 1.2, b.cz + CITY.blockSize / 2 + 1.2],
      [b.cx + CITY.blockSize / 2 + 1.2, b.cz + CITY.blockSize / 2 + 1.2],
    ];
    positions.forEach((p) => {
      if (rng() < 0.55) {
        const palm = makePalm();
        palm.position.set(p[0], 0, p[1]);
        palm.rotation.y = rng() * TAU;
        palm.scale.setScalar(0.9 + rng() * 0.5);
        group.add(palm);
      }
    });
  });

  // Along the beach
  const beachZ = CITY.beachStart + 4;
  for (let x = -CITY.worldHalf; x < CITY.worldHalf; x += 7) {
    if (rng() < 0.6) {
      const palm = makePalm();
      palm.position.set(x + rng() * 4 - 2, 0, beachZ + rng() * 8);
      palm.rotation.y = rng() * TAU;
      palm.scale.setScalar(1.0 + rng() * 0.6);
      group.add(palm);
    }
  }
}

// ------------- Street lamps ---------------
// Share all lamp geometries & materials across the city to keep draw calls low.
let _lampShared = null;
function getLampShared() {
  if (_lampShared) return _lampShared;
  _lampShared = {
    poleGeo: new THREE.CylinderGeometry(0.08, 0.12, 5.5, 6),
    armGeo: new THREE.BoxGeometry(1.3, 0.08, 0.08),
    bulbGeo: new THREE.SphereGeometry(0.18, 8, 6),
    haloGeo: new THREE.SphereGeometry(0.5, 8, 6),
    poleMat: new THREE.MeshLambertMaterial({ color: 0x222226 }),
    bulbMat: new THREE.MeshBasicMaterial({ color: 0xffd09a, toneMapped: false }),
    haloMat: new THREE.MeshBasicMaterial({
      color: 0xffe2b0,
      transparent: true,
      opacity: 0.2,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  };
  return _lampShared;
}

function makeLamp() {
  const s = getLampShared();
  const g = new THREE.Group();
  const pole = new THREE.Mesh(s.poleGeo, s.poleMat);
  pole.position.y = 2.75;
  g.add(pole);
  const arm = new THREE.Mesh(s.armGeo, s.poleMat);
  arm.position.set(0.6, 5.4, 0);
  g.add(arm);
  const bulb = new THREE.Mesh(s.bulbGeo, s.bulbMat);
  bulb.position.set(1.1, 5.4, 0);
  g.add(bulb);
  const halo = new THREE.Mesh(s.haloGeo, s.haloMat);
  halo.position.copy(bulb.position);
  g.add(halo);
  return g;
}

function scatterLamps(scene, layout, rng) {
  const group = new THREE.Group();
  group.name = "lamps";
  scene.add(group);

  layout.blocks.forEach((b) => {
    const corners = [
      [b.cx - CITY.blockSize / 2 - 2, b.cz - CITY.blockSize / 2 - 2, 0],
      [b.cx + CITY.blockSize / 2 + 2, b.cz - CITY.blockSize / 2 - 2, Math.PI * 0.5],
      [b.cx - CITY.blockSize / 2 - 2, b.cz + CITY.blockSize / 2 + 2, -Math.PI * 0.5],
      [b.cx + CITY.blockSize / 2 + 2, b.cz + CITY.blockSize / 2 + 2, Math.PI],
    ];
    corners.forEach(([x, z, ry]) => {
      const lamp = makeLamp();
      lamp.position.set(x, 0, z);
      lamp.rotation.y = ry;
      group.add(lamp);
    });
  });
}

// ------------- Layout (blocks & spawn points) --------------
function makeLayout(rng) {
  const blocks = [];
  const half = CITY.worldHalf;
  for (let i = 0; i < CITY.gridSize; i++) {
    for (let j = 0; j < CITY.gridSize; j++) {
      const cx = -half + i * CITY.cell + CITY.cell / 2;
      const cz = -half + j * CITY.cell + CITY.cell / 2;
      // Don't place a block where the beach starts
      if (cz + CITY.blockSize / 2 >= CITY.beachStart - 1) continue;
      blocks.push({ cx, cz, ix: i, iz: j });
    }
  }

  // Road centerlines (for AI traffic) — a list of node->node connections.
  const nodes = [];
  for (let i = 0; i <= CITY.gridSize; i++) {
    for (let j = 0; j <= CITY.gridSize; j++) {
      const x = -half + i * CITY.cell - CITY.cell + CITY.blockSize / 2 + CITY.roadWidth / 2;
      const z = -half + j * CITY.cell - CITY.cell + CITY.blockSize / 2 + CITY.roadWidth / 2;
      nodes.push({ x, z });
    }
  }

  return { blocks, nodes };
}

// ------------- Public API --------------
export function buildWorld(scene, seed = 1337) {
  const rng = makeRng(seed);

  // Lighting
  const hemi = new THREE.HemisphereLight(0xffc7e3, 0x2a1244, 0.55);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffb478, 1.3);
  sun.position.set(-120, 80, -160);
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  // Smaller shadow map + tighter ortho frustum dramatically lowers GPU cost.
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -90;
  sun.shadow.camera.right = 90;
  sun.shadow.camera.top = 90;
  sun.shadow.camera.bottom = -90;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 400;
  sun.shadow.bias = -0.0008;
  scene.add(sun);
  scene.add(sun.target);

  // soft fill from beach side (pink bounce)
  const fill = new THREE.DirectionalLight(0xff7eb6, 0.35);
  fill.position.set(50, 30, 250);
  scene.add(fill);

  scene.fog = new THREE.FogExp2(0x6f2dbd, 0.0035);

  const sky = makeSky(scene);
  const ocean = makeOcean(scene);
  makeBeach(scene);

  const layout = makeLayout(rng);
  const obstacles = [];
  makeGround(scene, layout);
  makeBuildings(scene, layout, rng, obstacles);
  scatterPalms(scene, layout, rng);
  scatterLamps(scene, layout, rng);

  return {
    sky,
    ocean,
    sun,
    layout,
    obstacles,
  };
}
