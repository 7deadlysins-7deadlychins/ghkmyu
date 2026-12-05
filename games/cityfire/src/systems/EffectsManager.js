// Pooled visual effects. Everything is preallocated - no garbage during play.
import * as THREE from 'three';
import { rand, randInt, clamp, TAU } from '../core/Utils.js';

const MAX_PARTICLES = 520;
const MAX_DECALS = 90;
const MAX_TRACERS = 28;
const MAX_CASINGS = 36;

export class EffectsManager {
  constructor(game) {
    this.game = game;
    this.scene = game.scene;
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._c = new THREE.Color();
    this._build();
  }

  _build() {
    const scene = this.scene;

    // ---- billboard particles --------------------------------------------
    // Two layers (normal + additive). Per-instance alpha is injected into the
    // basic material so particles can fade out instead of popping.
    const pTex = makeSoftDot();
    const normal = this._makeParticleLayer(pTex, THREE.NormalBlending, 5);
    const glow = this._makeParticleLayer(pTex, THREE.AdditiveBlending, 6);
    this.particleMesh = normal.mesh; this.particleAlpha = normal.alpha;
    this.glowMesh = glow.mesh; this.glowAlpha = glow.alpha;
    scene.add(this.particleMesh);
    scene.add(this.glowMesh);

    this.particles = [];
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false, life: 0, maxLife: 1,
        pos: new THREE.Vector3(), vel: new THREE.Vector3(),
        size: 1, endSize: 1, gravity: 0, drag: 1,
        color: new THREE.Color(), endColor: new THREE.Color(),
        spin: 0, rot: 0, additive: false,
      });
    }
    this.pCursor = 0;

    // ---- bullet decals ---------------------------------------------------
    const decalTex = makeHoleTexture();
    this.decalMat = new THREE.MeshBasicMaterial({
      map: decalTex, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    });
    this.decals = [];
    for (let i = 0; i < MAX_DECALS; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.decalMat);
      m.visible = false;
      m.renderOrder = 2;
      scene.add(m);
      this.decals.push({ mesh: m, life: 0 });
    }
    this.dCursor = 0;

    // ---- tracers ---------------------------------------------------------
    this.tracerMat = new THREE.MeshBasicMaterial({
      color: 0xffd88a, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.tracers = [];
    const tGeo = new THREE.BoxGeometry(0.05, 0.05, 1);
    for (let i = 0; i < MAX_TRACERS; i++) {
      const m = new THREE.Mesh(tGeo, this.tracerMat.clone());
      m.visible = false;
      m.frustumCulled = false;
      scene.add(m);
      this.tracers.push({ mesh: m, life: 0, maxLife: 0.06 });
    }
    this.tCursor = 0;

    // ---- shell casings ---------------------------------------------------
    this.casings = [];
    const cGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.05, 5);
    const cMat = new THREE.MeshLambertMaterial({ color: 0xd8b25a });
    for (let i = 0; i < MAX_CASINGS; i++) {
      const m = new THREE.Mesh(cGeo, cMat);
      m.visible = false;
      scene.add(m);
      this.casings.push({
        mesh: m, life: 0, vel: new THREE.Vector3(),
        spin: new THREE.Vector3(), rested: false,
      });
    }
    this.cCursor = 0;

    // ---- flash lights ----------------------------------------------------
    this.flashLights = [];
    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight(0xffcf8a, 0, 22, 2);
      l.visible = false;
      scene.add(l);
      this.flashLights.push({ light: l, life: 0, power: 0 });
    }
    this.fCursor = 0;
  }

  /** One instanced billboard layer with a per-instance alpha attribute. */
  _makeParticleLayer(texture, blending, renderOrder) {
    const geo = new THREE.PlaneGeometry(1, 1);
    const alpha = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES).fill(1), 1);
    alpha.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aAlpha', alpha);

    const mat = new THREE.MeshBasicMaterial({
      map: texture, transparent: true, depthWrite: false,
      blending, side: THREE.DoubleSide, fog: false,
    });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute float aAlpha;\nvarying float vAlpha;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvAlpha = aAlpha;');
      shader.fragmentShader = 'varying float vAlpha;\n' +
        shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n\tgl_FragColor.a *= vAlpha;');
    };
    mat.customProgramCacheKey = () => 'cityfire-particle-' + blending;

    const mesh = new THREE.InstancedMesh(geo, mat, MAX_PARTICLES);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.renderOrder = renderOrder;
    mesh.count = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) mesh.setColorAt(i, this._c.set(0xffffff));
    return { mesh, alpha };
  }

  // =============================================================== spawners
  _nextParticle() {
    for (let k = 0; k < MAX_PARTICLES; k++) {
      const p = this.particles[this.pCursor];
      this.pCursor = (this.pCursor + 1) % MAX_PARTICLES;
      if (!p.active) return p;
    }
    // All busy: steal the one we landed on.
    return this.particles[this.pCursor];
  }

  spawnParticle(opts) {
    const p = this._nextParticle();
    p.active = true;
    p.life = 0;
    p.maxLife = opts.life ?? 0.6;
    p.pos.copy(opts.pos);
    p.vel.copy(opts.vel || ZERO);
    p.size = opts.size ?? 0.2;
    p.endSize = opts.endSize ?? p.size;
    p.gravity = opts.gravity ?? 0;
    p.drag = opts.drag ?? 1;
    p.color.set(opts.color ?? 0xffffff);
    p.endColor.set(opts.endColor ?? opts.color ?? 0xffffff);
    p.additive = !!opts.additive;
    p.rot = opts.rot ?? Math.random() * TAU;
    p.spin = opts.spin ?? 0;
    return p;
  }

  /** Surface-appropriate bullet impact: sparks, dust puff and a hole decal. */
  bulletImpact(point, normal, tag = 'concrete') {
    const surface = mapSurface(tag);
    const n = this._v.copy(normal);

    const dustColor = { concrete: 0xbdb9ae, metal: 0xc8ccd0, glass: 0xcfe6f2, dirt: 0x8b7a5c, ground: 0x9a968c }[surface] || 0xb0aca4;
    const puffs = surface === 'metal' ? 2 : 4;
    for (let i = 0; i < puffs; i++) {
      this.spawnParticle({
        pos: point,
        vel: new THREE.Vector3(
          n.x * rand(0.6, 2.2) + rand(-1, 1),
          n.y * rand(0.6, 2.2) + rand(0.2, 1.6),
          n.z * rand(0.6, 2.2) + rand(-1, 1)),
        color: dustColor, endColor: dustColor,
        size: rand(0.12, 0.3), endSize: rand(0.5, 0.95),
        life: rand(0.35, 0.7), gravity: -1.4, drag: 2.6, spin: rand(-3, 3),
      });
    }
    if (surface === 'metal' || surface === 'concrete') {
      for (let i = 0; i < (surface === 'metal' ? 8 : 3); i++) {
        this.spawnParticle({
          pos: point,
          vel: new THREE.Vector3(
            n.x * rand(1, 5) + rand(-3, 3),
            n.y * rand(1, 5) + rand(0, 3),
            n.z * rand(1, 5) + rand(-3, 3)),
          color: 0xffd27a, endColor: 0xff5a20,
          size: rand(0.04, 0.09), endSize: 0.01,
          life: rand(0.16, 0.4), gravity: -9, drag: 0.6, additive: true,
        });
      }
    }
    this.addDecal(point, normal, rand(0.16, 0.26));
  }

  bloodHit(point, dir, big = false) {
    const count = big ? 10 : 5;
    for (let i = 0; i < count; i++) {
      this.spawnParticle({
        pos: point,
        vel: new THREE.Vector3(
          dir.x * rand(1, 3.5) + rand(-1.6, 1.6),
          rand(0.4, 2.6),
          dir.z * rand(1, 3.5) + rand(-1.6, 1.6)),
        color: 0xa8121c, endColor: 0x50060c,
        size: rand(0.07, 0.16), endSize: rand(0.02, 0.06),
        life: rand(0.3, 0.6), gravity: -11, drag: 1.2,
      });
    }
    // brief mist
    this.spawnParticle({
      pos: point, vel: new THREE.Vector3(dir.x * 0.6, 0.4, dir.z * 0.6),
      color: 0x8f0f18, endColor: 0x6a0a12,
      size: 0.28, endSize: 0.62, life: 0.28, drag: 3,
    });
  }

  addDecal(point, normal, size) {
    const d = this.decals[this.dCursor];
    this.dCursor = (this.dCursor + 1) % MAX_DECALS;
    d.mesh.visible = true;
    d.life = 22;
    d.mesh.position.copy(point).addScaledVector(normal, 0.012);
    d.mesh.lookAt(this._v.copy(point).add(normal));
    d.mesh.rotation.z = Math.random() * TAU;
    d.mesh.scale.set(size, size, size);
    d.mesh.material = this.decalMat;
  }

  tracer(from, to) {
    const t = this.tracers[this.tCursor];
    this.tCursor = (this.tCursor + 1) % MAX_TRACERS;
    const len = from.distanceTo(to);
    if (len < 0.5) return;
    t.mesh.visible = true;
    t.life = 0;
    t.maxLife = clamp(len / 480, 0.02, 0.08);
    t.mesh.position.copy(from).add(to).multiplyScalar(0.5);
    t.mesh.lookAt(to);
    t.mesh.scale.set(1, 1, len);
    t.mesh.material.opacity = 0.8;
  }

  muzzleFlash(pos, dir, scale = 1, light = true) {
    this.spawnParticle({
      pos, vel: new THREE.Vector3(dir.x * 2, dir.y * 2, dir.z * 2),
      color: 0xffe9a8, endColor: 0xff8a2a,
      size: 0.55 * scale, endSize: 0.14 * scale, life: 0.055, additive: true,
      spin: rand(-6, 6),
    });
    for (let i = 0; i < 3; i++) {
      this.spawnParticle({
        pos,
        vel: new THREE.Vector3(dir.x * rand(3, 9) + rand(-1.5, 1.5), dir.y * rand(3, 9) + rand(-1, 1), dir.z * rand(3, 9) + rand(-1.5, 1.5)),
        color: 0xffd07a, endColor: 0xff4a10,
        size: rand(0.03, 0.07) * scale, endSize: 0.005, life: rand(0.08, 0.18),
        gravity: -6, additive: true,
      });
    }
    // faint smoke
    this.spawnParticle({
      pos, vel: new THREE.Vector3(dir.x * 1.2 + rand(-.3, .3), 0.7, dir.z * 1.2 + rand(-.3, .3)),
      color: 0x8a8a8a, endColor: 0xaaaaaa, size: 0.16 * scale, endSize: 0.6 * scale,
      life: 0.5, drag: 2.4,
    });
    if (light) this.flash(pos, 1.4 * scale);
  }

  flash(pos, power = 1, color = 0xffcf8a) {
    const f = this.flashLights[this.fCursor];
    this.fCursor = (this.fCursor + 1) % this.flashLights.length;
    f.light.visible = true;
    f.light.position.copy(pos);
    f.light.color.set(color);
    f.power = 14 * power;
    f.light.intensity = f.power;
    f.life = 0.07;
  }

  shellCasing(pos, right, up) {
    const c = this.casings[this.cCursor];
    this.cCursor = (this.cCursor + 1) % MAX_CASINGS;
    c.mesh.visible = true;
    c.mesh.position.copy(pos);
    c.life = 2.2;
    c.rested = false;
    c.vel.set(
      right.x * rand(1.6, 3.2) + up.x * rand(0.5, 1.4) + rand(-.4, .4),
      rand(1.6, 2.8),
      right.z * rand(1.6, 3.2) + up.z * rand(0.5, 1.4) + rand(-.4, .4)
    );
    c.spin.set(rand(-16, 16), rand(-16, 16), rand(-16, 16));
  }

  smoke(pos, amount = 1, color = 0x555555) {
    for (let i = 0; i < amount; i++) {
      this.spawnParticle({
        pos, vel: new THREE.Vector3(rand(-.6, .6), rand(1, 2.4), rand(-.6, .6)),
        color, endColor: 0x2a2a2a,
        size: rand(0.4, 0.8), endSize: rand(1.6, 3), life: rand(0.9, 1.8),
        drag: 1.1, gravity: 0.5, spin: rand(-1, 1),
      });
    }
  }

  explosion(pos, radius = 6) {
    this.game.audio.explosion(pos);
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * TAU, s = rand(2, 12);
      this.spawnParticle({
        pos, vel: new THREE.Vector3(Math.cos(a) * s, rand(1, 9), Math.sin(a) * s),
        color: 0xffd06a, endColor: 0xd8321a,
        size: rand(0.5, 1.4), endSize: rand(0.1, 0.5), life: rand(0.25, 0.6),
        gravity: -4, drag: 1.6, additive: true,
      });
    }
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * TAU, s = rand(1, 6);
      this.spawnParticle({
        pos, vel: new THREE.Vector3(Math.cos(a) * s, rand(1.5, 6), Math.sin(a) * s),
        color: 0x4a4a4a, endColor: 0x1a1a1a,
        size: rand(0.8, 1.8), endSize: rand(3, 6), life: rand(1.1, 2.2),
        drag: 1.2, gravity: 0.8, spin: rand(-1.5, 1.5),
      });
    }
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * TAU, s = rand(3, 10);
      this.spawnParticle({
        pos, vel: new THREE.Vector3(Math.cos(a) * s, rand(3, 11), Math.sin(a) * s),
        color: 0x6a6a6a, endColor: 0x3a3a3a,
        size: rand(0.08, 0.18), endSize: 0.04, life: rand(0.7, 1.4),
        gravity: -14, drag: 0.4, spin: rand(-8, 8),
      });
    }
    this.flash(pos, 6, 0xffa040);

    // Push the player if they're close.
    const p = this.game.player;
    if (p && !p.dead) {
      const d = Math.hypot(p.position.x - pos.x, p.position.z - pos.z);
      if (d < radius * 2.4) {
        const falloff = 1 - d / (radius * 2.4);
        p.takeDamage(Math.round(58 * falloff * falloff), pos, 'explosion');
        p.addShake(0.9 * falloff);
      }
    }
    this.game.npcs?.damageRadius(pos, radius * 1.7, 120, null);
    this.game.vehicles?.damageRadius(pos, radius * 2.0, 90);
  }

  // ================================================================= update
  update(dt, camera) {
    this._q.copy(camera.quaternion);
    const pm = this.particleMesh, gm = this.glowMesh;
    let pi = 0, gi = 0;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) { p.active = false; continue; }
      const t = p.life / p.maxLife;

      p.vel.y += p.gravity * dt;
      if (p.drag > 0) {
        const f = Math.max(0, 1 - p.drag * dt);
        p.vel.x *= f; p.vel.z *= f; p.vel.y *= f;
      }
      p.pos.addScaledVector(p.vel, dt);
      p.rot += p.spin * dt;

      const size = p.size + (p.endSize - p.size) * t;
      this._c.copy(p.color).lerp(p.endColor, t);
      this._s.set(size, size, size);
      // ease-out fade, with a quick fade-in so nothing pops into existence
      const alpha = Math.min(1, (1 - t) * 1.6) * Math.min(1, p.life * 24);

      // billboard + spin around the view axis
      const rq = TMP_Q.setFromAxisAngle(FORWARD, p.rot).premultiply(this._q);
      this._m.compose(p.pos, rq, this._s);

      if (p.additive) {
        if (gi < MAX_PARTICLES) {
          gm.setMatrixAt(gi, this._m);
          gm.setColorAt(gi, this._c);
          this.glowAlpha.setX(gi, alpha);
          gi++;
        }
      } else if (pi < MAX_PARTICLES) {
        pm.setMatrixAt(pi, this._m);
        pm.setColorAt(pi, this._c);
        this.particleAlpha.setX(pi, alpha * 0.9);
        pi++;
      }
    }

    pm.count = pi;
    gm.count = gi;
    pm.instanceMatrix.needsUpdate = true;
    gm.instanceMatrix.needsUpdate = true;
    this.particleAlpha.needsUpdate = true;
    this.glowAlpha.needsUpdate = true;
    if (pm.instanceColor) pm.instanceColor.needsUpdate = true;
    if (gm.instanceColor) gm.instanceColor.needsUpdate = true;

    // ---- decals fade out --------------------------------------------------
    for (let i = 0; i < MAX_DECALS; i++) {
      const d = this.decals[i];
      if (!d.mesh.visible) continue;
      d.life -= dt;
      if (d.life <= 0) d.mesh.visible = false;
    }

    // ---- tracers ----------------------------------------------------------
    for (let i = 0; i < MAX_TRACERS; i++) {
      const t = this.tracers[i];
      if (!t.mesh.visible) continue;
      t.life += dt;
      const k = 1 - t.life / t.maxLife;
      if (k <= 0) { t.mesh.visible = false; continue; }
      t.mesh.material.opacity = k * 0.85;
    }

    // ---- casings ----------------------------------------------------------
    const col = this.game.world?.collision;
    for (let i = 0; i < MAX_CASINGS; i++) {
      const c = this.casings[i];
      if (!c.mesh.visible) continue;
      c.life -= dt;
      if (c.life <= 0) { c.mesh.visible = false; continue; }
      if (!c.rested) {
        c.vel.y -= 18 * dt;
        c.mesh.position.addScaledVector(c.vel, dt);
        c.mesh.rotation.x += c.spin.x * dt;
        c.mesh.rotation.y += c.spin.y * dt;
        c.mesh.rotation.z += c.spin.z * dt;
        const gy = col ? col.groundHeightAt(c.mesh.position.x, c.mesh.position.z) : 0;
        if (c.mesh.position.y <= gy + 0.012) {
          c.mesh.position.y = gy + 0.012;
          c.vel.multiplyScalar(0.28);
          c.vel.y = Math.abs(c.vel.y) * 0.35;
          c.spin.multiplyScalar(0.3);
          if (c.vel.lengthSq() < 0.2) { c.rested = true; c.vel.set(0, 0, 0); }
        }
      }
    }

    // ---- flash lights -----------------------------------------------------
    for (const f of this.flashLights) {
      if (!f.light.visible) continue;
      f.life -= dt;
      if (f.life <= 0) { f.light.visible = false; f.light.intensity = 0; continue; }
      f.light.intensity = f.power * (f.life / 0.07);
    }
  }
}

const ZERO = new THREE.Vector3();
const FORWARD = new THREE.Vector3(0, 0, 1);
const TMP_Q = new THREE.Quaternion();

function mapSurface(tag) {
  switch (tag) {
    case 'prop': return 'metal';
    case 'kerb': case 'building': case 'bounds': return 'concrete';
    case 'ground': return 'concrete';
    case 'vehicle': return 'metal';
    case 'flesh': return 'flesh';
    default: return 'concrete';
  }
}

function makeSoftDot() {
  const S = 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.75)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeHoleTexture() {
  const S = 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(8,8,10,0.95)');
  g.addColorStop(0.4, 'rgba(20,20,24,0.7)');
  g.addColorStop(0.75, 'rgba(40,40,44,0.25)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(S / 2, S / 2, S / 2, 0, TAU);
  ctx.fill();
  // a couple of cracks
  ctx.strokeStyle = 'rgba(30,30,34,0.5)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 5; i++) {
    const a = Math.random() * TAU;
    ctx.beginPath();
    ctx.moveTo(S / 2, S / 2);
    ctx.lineTo(S / 2 + Math.cos(a) * S * 0.45, S / 2 + Math.sin(a) * S * 0.45);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
