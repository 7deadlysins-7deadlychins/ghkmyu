// Every texture in CITYFIRE is drawn to a canvas at runtime - no image files,
// so there is nothing to fail to load.
import * as THREE from 'three';
import { makeCanvasTexture, makeRng } from '../core/Utils.js';

/** Metres of world covered by one repeat of a facade texture. */
export const FACADE_TILE = 12;

function noise(ctx, w, h, amount, alpha = 0.06) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
  if (alpha > 0) {
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    for (let i = 0; i < 40; i++) {
      const x = Math.random() * w, y = Math.random() * h;
      ctx.fillRect(x, y, Math.random() * w * 0.3, Math.random() * 3);
    }
  }
}

/**
 * A facade patch: `cols` x `rows` windows over FACADE_TILE metres.
 * Returns { map, emissiveMap } - the emissive map is the lit-window pattern.
 */
function makeFacade(seed, cols, rows, style) {
  const S = 512;
  const rng = makeRng(seed);
  const cw = S / cols, ch = S / rows;

  const map = makeCanvasTexture(S, S, (ctx) => {
    ctx.fillStyle = style.wall;
    ctx.fillRect(0, 0, S, S);
    // horizontal floor bands
    ctx.fillStyle = style.band;
    for (let r = 0; r < rows; r++) ctx.fillRect(0, r * ch, S, Math.max(2, ch * 0.09));
    if (style.pillars) {
      ctx.fillStyle = style.band;
      for (let c = 0; c < cols; c++) ctx.fillRect(c * cw, 0, Math.max(2, cw * 0.07), S);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const px = c * cw + cw * 0.18, py = r * ch + ch * 0.24;
        const pw = cw * 0.64, ph = ch * 0.5;
        const dark = rng.range(0.1, 0.32);
        ctx.fillStyle = `rgba(${Math.floor(28 + dark * 90)},${Math.floor(34 + dark * 100)},${Math.floor(44 + dark * 115)},1)`;
        ctx.fillRect(px, py, pw, ph);
        // glass highlight
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fillRect(px, py, pw, ph * 0.28);
        ctx.strokeStyle = style.frame;
        ctx.lineWidth = Math.max(1, cw * 0.035);
        ctx.strokeRect(px, py, pw, ph);
      }
    }
    noise(ctx, S, S, 22, 0.05);
  });

  const emissiveMap = makeCanvasTexture(S, S, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, S, S);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!rng.chance(0.42)) continue;
        const px = c * cw + cw * 0.18, py = r * ch + ch * 0.24;
        const warm = rng.range(0.6, 1);
        ctx.fillStyle = `rgb(${Math.floor(255 * warm)},${Math.floor(205 * warm)},${Math.floor(130 * warm)})`;
        ctx.fillRect(px, py, cw * 0.64, ch * 0.5);
      }
    }
  });

  return { map, emissiveMap };
}

function solidTexture(base, opts = {}) {
  const S = opts.size || 256;
  return makeCanvasTexture(S, S, (ctx) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, S, S);
    if (opts.lines) {
      ctx.strokeStyle = opts.lineColor || 'rgba(0,0,0,0.22)';
      ctx.lineWidth = opts.lineWidth || 2;
      const step = S / (opts.lines || 8);
      for (let i = 0; i <= opts.lines; i++) {
        ctx.beginPath(); ctx.moveTo(i * step, 0); ctx.lineTo(i * step, S); ctx.stroke();
        if (!opts.vertOnly) { ctx.beginPath(); ctx.moveTo(0, i * step); ctx.lineTo(S, i * step); ctx.stroke(); }
      }
    }
    if (opts.speckle) {
      for (let i = 0; i < opts.speckle; i++) {
        const a = Math.random() * 0.16;
        ctx.fillStyle = `rgba(${Math.random() < 0.5 ? 0 : 255},${Math.random() < 0.5 ? 0 : 255},255,${a})`;
        ctx.fillRect(Math.random() * S, Math.random() * S, Math.random() * 5 + 1, Math.random() * 5 + 1);
      }
    }
    noise(ctx, S, S, opts.noise ?? 26, opts.grime ?? 0.04);
  });
}

export class MaterialLibrary {
  constructor(quality = 'medium') {
    this.quality = quality;
    this.emissiveMaterials = [];   // toggled by the day/night cycle
    this._build();
  }

  _build() {
    // ---- facades ---------------------------------------------------------
    const styles = [
      { wall: '#8d94a3', band: '#767d8b', frame: 'rgba(20,24,32,.5)', pillars: true },
      { wall: '#a89282', band: '#96806f', frame: 'rgba(30,22,16,.5)', pillars: false },
      { wall: '#7f8b95', band: '#6b7680', frame: 'rgba(16,22,28,.55)', pillars: true },
      { wall: '#9c9a8e', band: '#87857a', frame: 'rgba(26,26,20,.5)', pillars: false },
      { wall: '#6f7a86', band: '#5d666f', frame: 'rgba(12,16,22,.6)', pillars: true },
    ];
    const grids = [[4, 4], [3, 4], [5, 4], [4, 3], [6, 4]];
    this.facades = styles.map((st, k) => {
      const [c, r] = grids[k];
      const { map, emissiveMap } = makeFacade(9001 + k * 77, c, r, st);
      const mat = new THREE.MeshLambertMaterial({
        map, emissiveMap, emissive: new THREE.Color(0, 0, 0), vertexColors: true,
      });
      this.emissiveMaterials.push(mat);
      return mat;
    });

    // ---- surfaces --------------------------------------------------------
    const concreteTex = solidTexture('#9a9a96', { speckle: 220, noise: 30 });
    concreteTex.repeat.set(4, 4);
    this.concrete = new THREE.MeshLambertMaterial({ map: concreteTex, vertexColors: true });

    const sidewalkTex = solidTexture('#a5a5a0', { lines: 8, lineColor: 'rgba(0,0,0,.16)', speckle: 160 });
    sidewalkTex.repeat.set(3, 3);
    this.sidewalk = new THREE.MeshLambertMaterial({ map: sidewalkTex, color: 0xbdbdb8 });

    const grassTex = solidTexture('#4c6b3a', { speckle: 500, noise: 40, grime: 0 });
    grassTex.repeat.set(6, 6);
    this.grass = new THREE.MeshLambertMaterial({ map: grassTex });

    const dirtTex = solidTexture('#7a6a52', { speckle: 380, noise: 34 });
    dirtTex.repeat.set(6, 6);
    this.dirt = new THREE.MeshLambertMaterial({ map: dirtTex });

    const lotTex = solidTexture('#4a4a4e', { lines: 6, lineColor: 'rgba(255,255,255,.10)', speckle: 120 });
    lotTex.repeat.set(3, 3);
    this.lot = new THREE.MeshLambertMaterial({ map: lotTex });

    const metalTex = solidTexture('#8e959b', { lines: 22, vertOnly: true, lineColor: 'rgba(0,0,0,.2)', noise: 18 });
    metalTex.repeat.set(2, 2);
    this.metal = new THREE.MeshLambertMaterial({ map: metalTex, vertexColors: true });

    const brickTex = makeCanvasTexture(256, 256, (ctx) => {
      ctx.fillStyle = '#6d4436'; ctx.fillRect(0, 0, 256, 256);
      ctx.fillStyle = '#8c5c48';
      for (let r = 0; r < 16; r++) {
        for (let c = 0; c < 8; c++) {
          const off = (r % 2) * 16;
          ctx.fillRect(c * 32 + off + 1, r * 16 + 1, 30, 14);
        }
      }
      noise(ctx, 256, 256, 26, 0.06);
    });
    brickTex.repeat.set(3, 3);
    this.brick = new THREE.MeshLambertMaterial({ map: brickTex, vertexColors: true });

    // ---- simple flat materials -------------------------------------------
    this.plain = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.plainInstanced = () => new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.glass = new THREE.MeshLambertMaterial({
      color: 0x9ed7ee, transparent: true, opacity: 0.34, side: THREE.DoubleSide,
      emissive: new THREE.Color(0x000000),
    });
    this.emissiveMaterials.push(this.glass);

    this.lampGlow = new THREE.MeshBasicMaterial({ color: 0xffe6a8 });
    this.roadPaint = new THREE.MeshLambertMaterial({ color: 0xd8d4c0 });
    this.foliage = new THREE.MeshLambertMaterial({ color: 0x3f6b34, vertexColors: true });
    this.bark = new THREE.MeshLambertMaterial({ color: 0x5a4630 });

    this.decal = new THREE.MeshBasicMaterial({
      color: 0x111111, transparent: true, opacity: 0.85, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4,
    });
  }

  /** Called by the day/night cycle: 0 = full day, 1 = full night. */
  setNightFactor(n) {
    const e = Math.pow(n, 1.4);
    for (const m of this.facades) m.emissive.setRGB(e * 0.95, e * 0.78, e * 0.5);
    this.glass.emissive.setRGB(e * 0.12, e * 0.16, e * 0.2);
  }
}

/**
 * Bake per-face UV scaling into a BoxGeometry so a shared tiling texture keeps a
 * constant real-world size regardless of building dimensions.
 * BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z (4 verts each).
 */
export function scaleBoxUVs(geo, w, h, d, tile = FACADE_TILE) {
  const uv = geo.attributes.uv;
  const su = [d / tile, d / tile, w / tile, w / tile, w / tile, w / tile];
  const sv = [h / tile, h / tile, d / tile, d / tile, h / tile, h / tile];
  for (let face = 0; face < 6; face++) {
    for (let k = 0; k < 4; k++) {
      const idx = face * 4 + k;
      uv.setXY(idx, uv.getX(idx) * su[face], uv.getY(idx) * sv[face]);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/** Fill a geometry's color attribute, optionally darkening the +Y face (roof). */
export function paintBox(geo, color, roofColor = null) {
  const count = geo.attributes.position.count;
  const colors = new Float32Array(count * 3);
  const c = new THREE.Color(color);
  const rc = roofColor ? new THREE.Color(roofColor) : c;
  for (let i = 0; i < count; i++) {
    const face = Math.floor(i / 4);
    const use = face === 2 ? rc : c;
    // Cheap fake AO: darken the -Y ring so buildings sit into the ground.
    const k = face === 3 ? 0.45 : 1;
    colors[i * 3] = use.r * k;
    colors[i * 3 + 1] = use.g * k;
    colors[i * 3 + 2] = use.b * k;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}
