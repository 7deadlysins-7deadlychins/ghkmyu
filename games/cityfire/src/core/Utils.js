// Small shared helpers: math, seeded RNG, timers.
import * as THREE from 'three';

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : clamp((v - a) / (b - a), 0, 1));
export const TAU = Math.PI * 2;

/** Frame-rate independent exponential smoothing. `speed` ~ how fast it converges. */
export const damp = (a, b, speed, dt) => lerp(a, b, 1 - Math.exp(-speed * dt));

/** Shortest signed angle from a to b (radians). */
export function angleDelta(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

export function moveAngleTowards(cur, target, maxStep) {
  const d = angleDelta(cur, target);
  return cur + clamp(d, -maxStep, maxStep);
}

/** Deterministic RNG (mulberry32) so the same seed always builds the same city. */
export function makeRng(seed = 1337) {
  let a = seed >>> 0;
  const rng = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.range = (min, max) => min + rng() * (max - min);
  rng.int = (min, max) => Math.floor(min + rng() * (max - min + 1));
  rng.pick = (arr) => arr[Math.floor(rng() * arr.length) % arr.length];
  rng.chance = (p) => rng() < p;
  rng.sign = () => (rng() < 0.5 ? -1 : 1);
  return rng;
}

/** Global gameplay RNG (non-deterministic bits like spread, barks). */
export const rand = (min = 0, max = 1) => min + Math.random() * (max - min);
export const randInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const chance = (p) => Math.random() < p;

/** Random point on a unit disc, useful for spread cones. */
export function randomInDisc(out = new THREE.Vector2()) {
  const a = Math.random() * TAU;
  const r = Math.sqrt(Math.random());
  return out.set(Math.cos(a) * r, Math.sin(a) * r);
}

export function distance2D(ax, az, bx, bz) {
  const dx = ax - bx, dz = az - bz;
  return Math.sqrt(dx * dx + dz * dz);
}
export function distance2DSq(ax, az, bx, bz) {
  const dx = ax - bx, dz = az - bz;
  return dx * dx + dz * dz;
}

export function formatMoney(n) {
  return '$' + Math.max(0, Math.floor(n)).toLocaleString('en-US');
}

/** Very small event bus so systems can stay decoupled. */
export class EventBus {
  constructor() { this.map = new Map(); }
  on(evt, fn) {
    if (!this.map.has(evt)) this.map.set(evt, new Set());
    this.map.get(evt).add(fn);
    return () => this.off(evt, fn);
  }
  off(evt, fn) { this.map.get(evt)?.delete(fn); }
  emit(evt, payload) {
    const set = this.map.get(evt);
    if (!set) return;
    for (const fn of set) {
      try { fn(payload); } catch (e) { console.warn('[bus]', evt, e); }
    }
  }
}

/** Generic pool for reusable objects (particles, decals, tracers). */
export class Pool {
  constructor(factory, size) {
    this.items = [];
    this.cursor = 0;
    for (let i = 0; i < size; i++) this.items.push(factory(i));
  }
  /** Round-robin acquire: oldest entry gets recycled when the pool is exhausted. */
  next() {
    const it = this.items[this.cursor];
    this.cursor = (this.cursor + 1) % this.items.length;
    return it;
  }
  forEach(fn) { for (let i = 0; i < this.items.length; i++) fn(this.items[i], i); }
}

/**
 * Canvas-generated textures - no external image files required.
 * Canvases are drawn in sRGB, so the texture must say so or everything
 * renders washed out under the renderer's sRGB output.
 */
export function makeCanvasTexture(w, h, draw, { colorSpace = THREE.SRGBColorSpace } = {}) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = colorSpace;
  return tex;
}

/** Cheap "is this point inside the camera view cone" test used for AI/LOS gating. */
export function inViewCone(fromPos, forward, targetPos, cosHalfAngle) {
  const dx = targetPos.x - fromPos.x;
  const dz = targetPos.z - fromPos.z;
  const len = Math.hypot(dx, dz) || 1e-5;
  return (dx / len) * forward.x + (dz / len) * forward.z >= cosHalfAngle;
}
