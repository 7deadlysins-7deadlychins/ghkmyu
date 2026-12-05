/**
 * particles.js - Point-sprite particle system.
 *
 * A pooled, allocation-light GPU particle engine with custom point-sprite
 * shaders and per-type emitters: tire smoke, impact sparks, exhaust puffs,
 * fireflies, and confetti. Emitter budgets scale with the quality preset and
 * dead slots are recycled so the hot path never allocates.
 */
import * as THREE from "three";
import { TAU, rand, pick } from "./utils.js";

// Shared point-sprite shader. The vertex shader scales `aSize` by perspective so
// that point sizes are in roughly world units, and the fragment shader either
// samples a soft circle texture or renders a solid square (for confetti).
const VERT_SHADER = `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (300.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG_SOFT = `
uniform sampler2D uTex;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec4 t = texture2D(uTex, gl_PointCoord);
  float a = t.a * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor, a);
}
`;

const FRAG_SQUARE = `
varying float vAlpha;
varying vec3 vColor;
void main() {
  if (vAlpha < 0.01) discard;
  gl_FragColor = vec4(vColor, vAlpha);
}
`;

// 64x64 radial gradient white -> transparent, reused by every soft emitter.
function makeSoftCircleTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0.0, "rgba(255,255,255,1)");
  g.addColorStop(0.45, "rgba(255,255,255,0.55)");
  g.addColorStop(1.0, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// Pooled buffer of point-sprite particles for one emitter type.
// Slots are sparse: an entry with lifetimes[i] <= 0 is "dead" and reusable.
class _Emitter {
  constructor({
    maxCount,
    blending,
    useSoftCircle,
    gravity = 0,
    drag = 0,
    sizeMode = "constant", // "constant" | "puff" | "shrink"
    fadeMode = "linear",   // "linear" | "pulse"
    texture = null,
  }) {
    this.maxCount = maxCount;
    this.gravity = gravity;
    this.drag = drag;
    this.sizeMode = sizeMode;
    this.fadeMode = fadeMode;

    this.positions = new Float32Array(maxCount * 3);
    this.colors = new Float32Array(maxCount * 3);
    this.sizes = new Float32Array(maxCount);
    this.alphas = new Float32Array(maxCount);
    this.velocities = new Float32Array(maxCount * 3);
    this.ages = new Float32Array(maxCount);
    this.lifetimes = new Float32Array(maxCount);
    this.initSizes = new Float32Array(maxCount);
    this.initAlphas = new Float32Array(maxCount);

    this.cursor = 0;
    this.maxLiveIdx = 0;

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    const colAttr = new THREE.BufferAttribute(this.colors, 3);
    const sizAttr = new THREE.BufferAttribute(this.sizes, 1);
    const alpAttr = new THREE.BufferAttribute(this.alphas, 1);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    sizAttr.setUsage(THREE.DynamicDrawUsage);
    alpAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("position", posAttr);
    geo.setAttribute("aColor", colAttr);
    geo.setAttribute("aSize", sizAttr);
    geo.setAttribute("aAlpha", alpAttr);
    geo.setDrawRange(0, 0);
    this.geometry = geo;

    const matOpts = {
      vertexShader: VERT_SHADER,
      fragmentShader: useSoftCircle ? FRAG_SOFT : FRAG_SQUARE,
      transparent: true,
      depthWrite: false,
      blending,
    };
    if (useSoftCircle) matOpts.uniforms = { uTex: { value: texture } };
    this.material = new THREE.ShaderMaterial(matOpts);

    this.points = new THREE.Points(this.geometry, this.material);
    // Particles spawn at arbitrary world points; let the renderer just draw them.
    this.points.frustumCulled = false;
  }

  _findDeadSlot() {
    let idx = this.cursor;
    for (let n = 0; n < this.maxCount; n++) {
      if (this.lifetimes[idx] <= 0) {
        let next = idx + 1;
        if (next >= this.maxCount) next = 0;
        this.cursor = next;
        return idx;
      }
      idx++;
      if (idx >= this.maxCount) idx = 0;
    }
    return -1;
  }

  spawn(x, y, z, vx, vy, vz, r, g, b, size, alpha, lifetime) {
    const slot = this._findDeadSlot();
    if (slot < 0) return -1;
    const i3 = slot * 3;
    this.positions[i3 + 0] = x;
    this.positions[i3 + 1] = y;
    this.positions[i3 + 2] = z;
    this.velocities[i3 + 0] = vx;
    this.velocities[i3 + 1] = vy;
    this.velocities[i3 + 2] = vz;
    this.colors[i3 + 0] = r;
    this.colors[i3 + 1] = g;
    this.colors[i3 + 2] = b;
    this.sizes[slot] = size;
    this.alphas[slot] = alpha;
    this.initSizes[slot] = size;
    this.initAlphas[slot] = alpha;
    this.ages[slot] = 0;
    this.lifetimes[slot] = lifetime;
    if (slot + 1 > this.maxLiveIdx) this.maxLiveIdx = slot + 1;
    return slot;
  }

  update(dt) {
    let highest = 0;
    for (let i = 0; i < this.maxCount; i++) {
      const life = this.lifetimes[i];
      if (life <= 0) continue;
      const age = this.ages[i] + dt;
      const t = age / life;
      if (t >= 1) {
        this.lifetimes[i] = 0;
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        continue;
      }
      this.ages[i] = age;
      const i3 = i * 3;

      if (this.gravity !== 0) this.velocities[i3 + 1] -= this.gravity * dt;
      if (this.drag > 0) {
        const f = Math.max(0, 1 - this.drag * dt);
        this.velocities[i3 + 0] *= f;
        this.velocities[i3 + 1] *= f;
        this.velocities[i3 + 2] *= f;
      }
      this.positions[i3 + 0] += this.velocities[i3 + 0] * dt;
      this.positions[i3 + 1] += this.velocities[i3 + 1] * dt;
      this.positions[i3 + 2] += this.velocities[i3 + 2] * dt;

      // Alpha curve
      let a;
      if (this.fadeMode === "pulse") {
        // 0 -> max @ t=0.5 -> 0 (nice "blink" for fireflies)
        a = this.initAlphas[i] * 4 * t * (1 - t);
      } else {
        a = this.initAlphas[i] * (1 - t);
      }
      this.alphas[i] = a;

      // Size curve
      let s;
      if (this.sizeMode === "puff") {
        // Expand then shrink (smoke/exhaust feel).
        s = this.initSizes[i] * (0.65 + 0.95 * Math.sin(t * Math.PI));
      } else if (this.sizeMode === "shrink") {
        s = this.initSizes[i] * (1 - 0.85 * t);
      } else {
        s = this.initSizes[i];
      }
      this.sizes[i] = s;

      highest = i + 1;
    }

    this.maxLiveIdx = highest;
    this.geometry.setDrawRange(0, highest);
    if (highest > 0) {
      this.geometry.attributes.position.needsUpdate = true;
      this.geometry.attributes.aColor.needsUpdate = true;
      this.geometry.attributes.aSize.needsUpdate = true;
      this.geometry.attributes.aAlpha.needsUpdate = true;
    }
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

export class ParticleSystem {
  constructor(scene, { maxParticles = 600 } = {}) {
    this.scene = scene;
    this.maxParticles = maxParticles;

    // Spec budgets (sum 520, leaves headroom under the 600 default).
    const base = { smoke: 120, impact: 120, exhaust: 80, fireflies: 80, confetti: 120 };
    const scale = maxParticles / 600;
    const budget = {
      smoke: Math.max(8, Math.round(base.smoke * scale)),
      impact: Math.max(8, Math.round(base.impact * scale)),
      exhaust: Math.max(8, Math.round(base.exhaust * scale)),
      fireflies: Math.max(8, Math.round(base.fireflies * scale)),
      confetti: Math.max(8, Math.round(base.confetti * scale)),
    };

    this._softTex = makeSoftCircleTexture();

    this.emitters = {
      smoke: new _Emitter({
        maxCount: budget.smoke,
        blending: THREE.NormalBlending,
        useSoftCircle: true,
        gravity: -0.5, // slight buoyancy
        drag: 0.4,
        sizeMode: "puff",
        fadeMode: "linear",
        texture: this._softTex,
      }),
      impact: new _Emitter({
        maxCount: budget.impact,
        blending: THREE.AdditiveBlending,
        useSoftCircle: true,
        gravity: 14,
        drag: 0.6,
        sizeMode: "shrink",
        fadeMode: "linear",
        texture: this._softTex,
      }),
      exhaust: new _Emitter({
        maxCount: budget.exhaust,
        blending: THREE.NormalBlending,
        useSoftCircle: true,
        gravity: -0.3,
        drag: 1.0,
        sizeMode: "puff",
        fadeMode: "linear",
        texture: this._softTex,
      }),
      fireflies: new _Emitter({
        maxCount: budget.fireflies,
        blending: THREE.AdditiveBlending,
        useSoftCircle: true,
        gravity: 0,
        drag: 0,
        sizeMode: "constant",
        fadeMode: "pulse",
        texture: this._softTex,
      }),
      confetti: new _Emitter({
        maxCount: budget.confetti,
        blending: THREE.NormalBlending,
        useSoftCircle: false,
        gravity: 9,
        drag: 0.15,
        sizeMode: "constant",
        fadeMode: "linear",
      }),
    };

    for (const k in this.emitters) scene.add(this.emitters[k].points);

    this._tmpColor = new THREE.Color();
  }

  update(dt) {
    for (const k in this.emitters) this.emitters[k].update(dt);
  }

  emitTireSmoke(position, velocityHint = null) {
    const em = this.emitters.smoke;
    const count = 2 + Math.floor(Math.random() * 3); // 2-4
    const hx = velocityHint ? velocityHint.x : 0;
    const hz = velocityHint ? velocityHint.z : 0;
    const c = this._tmpColor.setHex(0xeeeeee);
    for (let i = 0; i < count; i++) {
      em.spawn(
        position.x + rand(-0.18, 0.18),
        position.y + 0.05,
        position.z + rand(-0.18, 0.18),
        hx * 0.45 + rand(-0.3, 0.3),
        0.55 + rand(0, 0.25),
        hz * 0.45 + rand(-0.3, 0.3),
        c.r, c.g, c.b,
        0.9 + rand(0, 0.6),
        0.5 + rand(0, 0.2),
        1.0 + rand(0, 0.6)
      );
    }
  }

  emitImpact(position, color = 0xffaa55, count = 10) {
    const em = this.emitters.impact;
    const c = this._tmpColor.setHex(color);
    for (let i = 0; i < count; i++) {
      const angle = rand(0, TAU);
      const horiz = rand(2.5, 5.5);
      em.spawn(
        position.x,
        position.y + 0.08,
        position.z,
        Math.cos(angle) * horiz,
        rand(2.5, 5.5),
        Math.sin(angle) * horiz,
        c.r, c.g, c.b,
        0.32 + rand(0, 0.25),
        0.9 + rand(0, 0.1),
        0.4 + rand(0, 0.3)
      );
    }
  }

  emitExhaust(position, headingVec) {
    const em = this.emitters.exhaust;
    const c = this._tmpColor.setHex(0x2a2a2a);
    // Drift opposite the car's facing direction so the puff trails behind.
    const bx = headingVec ? -headingVec.x : 0;
    const bz = headingVec ? -headingVec.z : 0;
    em.spawn(
      position.x + rand(-0.06, 0.06),
      position.y,
      position.z + rand(-0.06, 0.06),
      bx * 0.55 + rand(-0.18, 0.18),
      0.35 + rand(0, 0.15),
      bz * 0.55 + rand(-0.18, 0.18),
      c.r, c.g, c.b,
      0.4 + rand(0, 0.25),
      0.4 + rand(0, 0.1),
      0.6 + rand(0, 0.3)
    );
  }

  emitFireflies(centerPos, radius = 30) {
    const em = this.emitters.fireflies;
    const count = 1 + Math.floor(Math.random() * 2); // 1-2
    const palette = [0x20e9ff, 0xff3ea5];
    for (let i = 0; i < count; i++) {
      const angle = rand(0, TAU);
      const r = Math.sqrt(Math.random()) * radius;
      const c = this._tmpColor.setHex(pick(palette));
      em.spawn(
        centerPos.x + Math.cos(angle) * r,
        (centerPos.y ?? 0) + 1.2 + rand(0, 2.0),
        centerPos.z + Math.sin(angle) * r,
        rand(-0.35, 0.35),
        rand(-0.12, 0.18),
        rand(-0.35, 0.35),
        c.r, c.g, c.b,
        0.22 + rand(0, 0.12),
        0.95,
        5.5 + rand(0, 1.5)
      );
    }
  }

  emitConfetti(position, color = 0xff3ea5) {
    const em = this.emitters.confetti;
    const palette = [color, 0x20e9ff, 0xffe85c, 0x4cd964, 0xffffff, 0xff8a3d];
    const count = 18;
    for (let i = 0; i < count; i++) {
      const angle = rand(0, TAU);
      const horiz = rand(1.5, 4.5);
      const c = this._tmpColor.setHex(pick(palette));
      em.spawn(
        position.x + rand(-0.1, 0.1),
        position.y + 0.25,
        position.z + rand(-0.1, 0.1),
        Math.cos(angle) * horiz,
        rand(4, 8),
        Math.sin(angle) * horiz,
        c.r, c.g, c.b,
        0.45 + rand(0, 0.25),
        1.0,
        1.2 + rand(0, 0.9)
      );
    }
  }

  dispose() {
    for (const k in this.emitters) {
      const em = this.emitters[k];
      this.scene.remove(em.points);
      em.dispose();
    }
    this.emitters = {};
    if (this._softTex) {
      this._softTex.dispose();
      this._softTex = null;
    }
  }
}
