// Builds the entire city: geometry, collision, props, lighting and the day/night
// cycle. Static geometry is merged or instanced so the whole world costs only a
// few dozen draw calls.
import * as THREE from 'three';
import { CityLayout, CITY, lineAt, roadWidth } from './CityLayout.js';
import { CollisionWorld } from './Collision.js';
import { MaterialLibrary, scaleBoxUVs, paintBox } from './Materials.js';
import { MeshBuilder, InstancedBatch, makeSignTexture } from './Props.js';
import { makeCanvasTexture, makeRng, clamp, lerp, TAU } from '../core/Utils.js';

const SKY_VERT = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAG = `
varying vec3 vDir;
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 sunColor;
uniform vec3 sunDir;
void main() {
  float h = clamp(vDir.y * 1.15 + 0.08, 0.0, 1.0);
  vec3 col = mix(horizonColor, topColor, pow(h, 0.72));
  float d = max(dot(normalize(vDir), normalize(sunDir)), 0.0);
  col += sunColor * pow(d, 220.0) * 2.4;              // sun disc
  col += sunColor * pow(d, 5.0) * 0.16;               // glow
  gl_FragColor = vec4(col, 1.0);
}`;

export class World {
  constructor(game, quality = 'medium') {
    this.game = game;
    this.quality = quality;
    this.scene = game.scene;
    this.layout = new CityLayout(20260815);
    this.collision = new CollisionWorld();
    this.mats = new MaterialLibrary(quality);
    this.rng = makeRng(555);

    this.dayTime = 10.5;              // hours
    this.daySpeed = 24 / (18 * 60);   // one full day per 18 real minutes
    this.nightFactor = 0;
    this.trafficPhase = 0;            // 0 = north/south green, 1 = east/west green
    this._phaseTimer = 0;
    this._lightBatches = null;
    this.shops = [];
    this.interiorLights = [];
    this.nightOnly = [];              // objects only visible after dark
    this.mapCanvas = null;

    // Reused every frame by the day/night cycle (avoids per-frame allocation).
    this._sunDir = new THREE.Vector3();
    this._cTop = new THREE.Color();
    this._cHor = new THREE.Color();
    this._DAY_TOP = new THREE.Color(0x2a6fb5);
    this._NIGHT_TOP = new THREE.Color(0x05070f);
    this._DAY_HOR = new THREE.Color(0xbcd4e6);
    this._NIGHT_HOR = new THREE.Color(0x151b2c);
    this._DUSK_HOR = new THREE.Color(0xd97a3c);
  }

  async build(onProgress = () => {}) {
    // Yield with a timer rather than rAF: rAF is throttled to zero in a
    // background tab, which would stall the loading screen forever.
    const step = async (pct, label, fn) => {
      onProgress(pct, label);
      await new Promise((r) => setTimeout(r, 0));
      fn();
    };
    await step(8, 'Raising the skyline…', () => this._buildSkyAndLight());
    await step(20, 'Pouring asphalt…', () => this._buildGround());
    await step(34, 'Zoning districts…', () => this._buildBlocks());
    await step(52, 'Constructing buildings…', () => this._buildBuildings());
    await step(68, 'Fitting out interiors…', () => this._buildInteriors());
    await step(82, 'Dressing the streets…', () => this._buildProps());
    await step(93, 'Drawing the map…', () => { this._buildMapCanvas(); this._buildBounds(); });
    onProgress(100, 'Ready.');
  }

  // ============================================================ sky + light
  _buildSkyAndLight() {
    const scene = this.scene;
    this.skyUniforms = {
      topColor: { value: new THREE.Color(0x2a6fb5) },
      horizonColor: { value: new THREE.Color(0xbcd4e6) },
      sunColor: { value: new THREE.Color(0xfff2d0) },
      sunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
    };
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(1200, 24, 14),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
        uniforms: this.skyUniforms, side: THREE.BackSide, depthWrite: false, fog: false,
      })
    );
    sky.frustumCulled = false;
    sky.renderOrder = -1000;
    scene.add(sky);
    this.sky = sky;

    // Stars fade in at night.
    const starCount = 700;
    const pos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const u = Math.random() * TAU, v = Math.random() * 0.75 + 0.05;
      const r = 1000;
      pos[i * 3] = Math.cos(u) * Math.cos(v) * r;
      pos[i * 3 + 1] = Math.sin(v) * r;
      pos[i * 3 + 2] = Math.sin(u) * Math.cos(v) * r;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
      color: 0xffffff, size: 2.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false,
    }));
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -999;
    scene.add(this.stars);

    this.sun = new THREE.DirectionalLight(0xfff0d8, 2.0);
    this.sun.position.set(120, 200, 90);
    if (this.quality !== 'low') {
      this.sun.castShadow = true;
      const s = this.quality === 'high' ? 2048 : 1024;
      this.sun.shadow.mapSize.set(s, s);
      const extent = this.quality === 'high' ? 90 : 65;
      const c = this.sun.shadow.camera;
      c.left = -extent; c.right = extent; c.top = extent; c.bottom = -extent;
      c.near = 1; c.far = 480;
      this.sun.shadow.bias = -0.0009;
      this.sun.shadow.normalBias = 0.03;
    }
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbcd8f0, 0x4a4438, 0.55);
    scene.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0xffffff, 0.16);
    scene.add(this.ambient);

    scene.fog = new THREE.Fog(0xbcd4e6, 140, this.quality === 'low' ? 380 : 620);
  }

  // ================================================================= ground
  _buildGround() {
    const asphalt = makeCanvasTexture(256, 256, (ctx) => {
      ctx.fillStyle = '#4b4e55';
      ctx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 2600; i++) {
        const g = Math.random();
        ctx.fillStyle = `rgba(${g < .5 ? 44 : 118},${g < .5 ? 45 : 120},${g < .5 ? 50 : 128},${Math.random() * .5})`;
        ctx.fillRect(Math.random() * 256, Math.random() * 256, Math.random() * 3 + 1, Math.random() * 3 + 1);
      }
      // faint patch repairs
      ctx.fillStyle = 'rgba(0,0,0,.12)';
      for (let i = 0; i < 8; i++) ctx.fillRect(Math.random() * 256, Math.random() * 256, Math.random() * 60, Math.random() * 40);
    });
    asphalt.repeat.set(180, 180);
    asphalt.anisotropy = 8;

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(1440, 1440),
      new THREE.MeshLambertMaterial({ map: asphalt })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.matrixAutoUpdate = false;
    ground.updateMatrix();
    ground.name = 'ground';
    this.scene.add(ground);

    // ---- road markings as real geometry (crisp at any distance) ----------
    const mb = new MeshBuilder();
    const paint = this.mats.roadPaint;
    const dash = (x, z, w, d) => {
      const g = new THREE.BoxGeometry(w, 0.04, d);
      g.translate(x, 0.021, z);
      paintBox(g, 0xffffff);
      mb.add('paint', paint, g);
    };

    const N = CITY.LINES;
    for (let i = 0; i < N; i++) {
      const rw = roadWidth(i);
      const pos = lineAt(i);
      // centre dashes along both axes
      for (let t = -CITY.HALF; t < CITY.HALF; t += 12) {
        const nearNode = Math.abs(((t + CITY.HALF) % CITY.CELL) - 0) < 12 ||
                         Math.abs(((t + CITY.HALF) % CITY.CELL) - CITY.CELL) < 12;
        if (nearNode) continue;                    // keep junctions clear
        dash(pos, t + 2.5, 0.22, 5);               // vertical road (varies in Z)
        dash(t + 2.5, pos, 5, 0.22);               // horizontal road
      }
      // solid edge lines
      const edge = rw / 2 - 0.9;
      const eg1 = new THREE.BoxGeometry(0.16, 0.04, 1200); eg1.translate(pos - edge, 0.02, 0); paintBox(eg1, 0xe8e4d0); mb.add('paint', paint, eg1);
      const eg2 = new THREE.BoxGeometry(0.16, 0.04, 1200); eg2.translate(pos + edge, 0.02, 0); paintBox(eg2, 0xe8e4d0); mb.add('paint', paint, eg2);
      const eg3 = new THREE.BoxGeometry(1200, 0.04, 0.16); eg3.translate(0, 0.02, pos - edge); paintBox(eg3, 0xe8e4d0); mb.add('paint', paint, eg3);
      const eg4 = new THREE.BoxGeometry(1200, 0.04, 0.16); eg4.translate(0, 0.02, pos + edge); paintBox(eg4, 0xe8e4d0); mb.add('paint', paint, eg4);
    }

    // ---- crosswalks at signalled junctions --------------------------------
    for (const n of this.layout.nodes) {
      if (!n.light) continue;
      const rwx = roadWidth(n.i), rwz = roadWidth(n.j);
      for (let s = 0; s < 4; s++) {
        const along = s < 2 ? rwx : rwz;
        for (let k = -2; k <= 2; k++) {
          const off = k * 1.5;
          const dist = (s < 2 ? rwz : rwx) / 2 + 1.6;
          const sgn = s % 2 === 0 ? 1 : -1;
          if (s < 2) dash(n.x + off, n.z + sgn * dist, 0.85, 3.2);
          else dash(n.x + sgn * dist, n.z + off, 3.2, 0.85);
        }
      }
    }
    mb.flush(this.scene, { castShadow: false, receiveShadow: true });
  }

  // ================================================================= blocks
  _buildBlocks() {
    const mb = new MeshBuilder();
    const kerbH = CITY.KERB_H;

    for (const b of this.layout.blocks) {
      const pw = b.padX1 - b.padX0, pd = b.padZ1 - b.padZ0;
      // raised sidewalk pad (kerb)
      const kerb = new THREE.BoxGeometry(pw, kerbH, pd);
      kerb.translate(b.cx, kerbH / 2, b.cz);
      paintBox(kerb, 0xbfbfba, 0xcfcfc8);
      mb.add('sidewalk', this.mats.sidewalk, kerb);
      this.collision.addBox(b.cx, kerbH / 2, b.cz, pw, kerbH, pd, 'kerb');

      // interior lot surface
      const lw = b.x1 - b.x0, ld = b.z1 - b.z0;
      let mat = this.mats.lot, key = 'lot', color = 0xffffff;
      if (b.type === 'park') { mat = this.mats.grass; key = 'grass'; }
      else if (b.type === 'house') { mat = this.mats.grass; key = 'grass'; }
      else if (b.type === 'scrub' || b.type === 'ruins') { mat = this.mats.dirt; key = 'dirt'; }
      else if (b.type === 'plaza' || b.district === 'downtown') { mat = this.mats.lot; key = 'lot'; }

      const lot = new THREE.PlaneGeometry(lw, ld);
      lot.rotateX(-Math.PI / 2);
      lot.translate(b.cx, kerbH + 0.012, b.cz);
      mb.add(key, mat, lot);

      // parking bay stripes
      if (b.type === 'parking') {
        const stripes = Math.floor(lw / 3);
        for (let s = 1; s < stripes; s++) {
          const g = new THREE.BoxGeometry(0.14, 0.03, ld * 0.42);
          g.translate(b.x0 + s * 3, kerbH + 0.03, b.cz);
          paintBox(g, 0xf0ecd8);
          mb.add('paint2', this.mats.roadPaint, g);
        }
      }
    }
    mb.flush(this.scene, { castShadow: false, receiveShadow: true });
  }

  // ============================================================== buildings
  _buildBuildings() {
    const mb = new MeshBuilder();
    const rng = makeRng(4242);
    const facadeCount = this.mats.facades.length;
    const kerbH = CITY.KERB_H;

    const tints = {
      tower: [0xb9c3d0, 0xa8b6c6, 0xcfd6dd, 0x9fb0bf, 0xc4c9cc],
      office: [0xc2bfb4, 0xb4bcc4, 0xd0cabc, 0xa9b2ae],
      apartment: [0xc8b49c, 0xbfae9d, 0xd2c0a8, 0xb0a493, 0xc9b8b0],
      house: [0xd8c9a8, 0xc9d0b4, 0xe0cfc0, 0xbfc9d0, 0xd6bda8],
      warehouse: [0x9aa2a6, 0x8f9a94, 0xa6a094, 0x94969c],
      ruin: [0x8a8378, 0x7d766c, 0x94897c],
      shop: [0xc0b8a8],
    };

    for (const b of this.layout.blocks) {
      for (const bd of b.buildings) {
        if (bd.interior) continue;                 // handled by _buildInteriors
        const h = bd.h;
        const variant = rng.int(0, facadeCount - 1);
        const tint = rng.pick(tints[bd.kind] || tints.office);

        const geo = new THREE.BoxGeometry(bd.w, h, bd.d);
        scaleBoxUVs(geo, bd.w, h, bd.d);
        paintBox(geo, tint, 0x6e6e68);
        geo.translate(bd.x, kerbH + h / 2, bd.z);
        mb.add('facade' + variant, this.mats.facades[variant], geo);

        this.collision.addBox(bd.x, kerbH + h / 2, bd.z, bd.w, h, bd.d, 'building');

        // ---- roof slab + parapet ----------------------------------------
        const roofY = kerbH + h;
        const slab = new THREE.BoxGeometry(bd.w + 0.5, 0.45, bd.d + 0.5);
        slab.translate(bd.x, roofY + 0.22, bd.z);
        paintBox(slab, 0x5f6066, 0x74757c);
        mb.add('concrete', this.mats.concrete, slab);

        if (h > 9 && bd.kind !== 'house') {
          const pw = 0.4, ph = rng.range(0.8, 1.5);
          const mk = (x, z, w, d) => {
            const g = new THREE.BoxGeometry(w, ph, d);
            g.translate(x, roofY + 0.45 + ph / 2, z);
            paintBox(g, 0x8b8c90, 0x9a9b9f);
            mb.add('concrete', this.mats.concrete, g);
          };
          mk(bd.x, bd.z - bd.d / 2, bd.w + 0.5, pw);
          mk(bd.x, bd.z + bd.d / 2, bd.w + 0.5, pw);
          mk(bd.x - bd.w / 2, bd.z, pw, bd.d + 0.5);
          mk(bd.x + bd.w / 2, bd.z, pw, bd.d + 0.5);

          // rooftop clutter
          const units = rng.int(1, 3);
          for (let u = 0; u < units; u++) {
            const uw = rng.range(1.6, 3.4), ud = rng.range(1.4, 2.8), uh = rng.range(1, 2.2);
            const g = new THREE.BoxGeometry(uw, uh, ud);
            g.translate(bd.x + rng.range(-bd.w * .3, bd.w * .3), roofY + 0.45 + uh / 2,
                        bd.z + rng.range(-bd.d * .3, bd.d * .3));
            paintBox(g, 0x9fa3a6, 0xb2b6b9);
            mb.add('metal', this.mats.metal, g);
          }
          if (rng.chance(0.35)) {                  // water tank
            const tg = new THREE.CylinderGeometry(1.1, 1.3, 2.6, 8);
            tg.translate(bd.x + rng.range(-bd.w * .25, bd.w * .25), roofY + 1.8,
                         bd.z + rng.range(-bd.d * .25, bd.d * .25));
            paintBoxGeneric(tg, 0x7a6a58);
            mb.add('metal', this.mats.metal, tg);
          }
        }

        // ---- ground floor detail ----------------------------------------
        if (bd.kind !== 'house' && bd.kind !== 'ruin' && bd.w > 8) {
          const awn = new THREE.BoxGeometry(bd.w * 0.5, 0.25, 1.7);
          awn.translate(bd.x, kerbH + 3.2, bd.z + bd.d / 2 + 0.7);
          paintBox(awn, rng.pick([0x8c3b3b, 0x2f5d7a, 0x3d6b46, 0x6b5a2f]));
          mb.add('plain', this.mats.plain, awn);

          const door = new THREE.BoxGeometry(2.4, 2.6, 0.2);
          door.translate(bd.x, kerbH + 1.3, bd.z + bd.d / 2 + 0.06);
          paintBox(door, 0x2a2f38);
          mb.add('plain', this.mats.plain, door);
        }
        // pitched roof for houses
        if (bd.roof) {
          const rg = new THREE.ConeGeometry(Math.max(bd.w, bd.d) * 0.72, 2.4, 4);
          rg.rotateY(Math.PI / 4);
          rg.translate(bd.x, roofY + 1.5, bd.z);
          paintBoxGeneric(rg, rng.pick([0x7a4436, 0x5c4a3a, 0x6d3f34]));
          mb.add('plain', this.mats.plain, rg);
        }
      }
    }
    mb.flush(this.scene, { castShadow: true, receiveShadow: true });
  }

  // ============================================================== interiors
  _buildInteriors() {
    const mb = new MeshBuilder();
    const kerbH = CITY.KERB_H;
    const signs = [];

    const SHOP_META = {
      gunshop:   { name: 'AMMU-CITY',   color: 0x8a4a2a, sign: '#ff8c2b', kind: 'gunshop' },
      store:     { name: 'QUICKSTOP',   color: 0x2f6a7a, sign: '#4fd6ff', kind: 'store' },
      safehouse: { name: 'SAFE HOUSE',  color: 0x4a5a3a, sign: '#a8ff7b', kind: 'safehouse' },
      garage:    { name: 'LOCKUP',      color: 0x6a5a2a, sign: '#ffd23f', kind: 'garage' },
      gasmart:   { name: 'FUEL STOP',   color: 0x7a3a3a, sign: '#ff5a5a', kind: 'gasmart' },
    };

    for (const b of this.layout.blocks) {
      for (const bd of b.buildings) {
        if (!bd.interior) continue;
        const meta = SHOP_META[bd.interior] || SHOP_META.store;
        const { x, z, w, d, h } = bd;
        const t = 0.4;                                    // wall thickness
        const doorW = 4.0;
        const floorY = kerbH;

        // floor
        const fl = new THREE.BoxGeometry(w, 0.12, d);
        fl.translate(x, floorY + 0.06, z);
        paintBox(fl, 0x7e7a72, 0x8b877e);
        mb.add('concrete', this.mats.concrete, fl);

        const wall = (cx, cy, cz, sw, sh, sd, col) => {
          const g = new THREE.BoxGeometry(sw, sh, sd);
          g.translate(cx, cy, cz);
          paintBox(g, col ?? meta.color);
          mb.add('brick', this.mats.brick, g);
          this.collision.addBox(cx, cy, cz, sw, sh, sd, 'building');
        };

        // back + sides
        wall(x, floorY + h / 2, z - d / 2, w, h, t);
        wall(x - w / 2, floorY + h / 2, z, t, h, d);
        wall(x + w / 2, floorY + h / 2, z, t, h, d);
        // front with door gap
        const side = (w - doorW) / 2;
        wall(x - (doorW / 2 + side / 2), floorY + h / 2, z + d / 2, side, h, t);
        wall(x + (doorW / 2 + side / 2), floorY + h / 2, z + d / 2, side, h, t);
        wall(x, floorY + h - 0.6, z + d / 2, doorW, 1.2, t);   // lintel

        // glass front panes beside the door
        const gl = new THREE.BoxGeometry(side * 0.8, h * 0.45, 0.08);
        gl.translate(x - (doorW / 2 + side / 2), floorY + h * 0.55, z + d / 2 + 0.16);
        mb.add('glass', this.mats.glass, gl);
        const gl2 = new THREE.BoxGeometry(side * 0.8, h * 0.45, 0.08);
        gl2.translate(x + (doorW / 2 + side / 2), floorY + h * 0.55, z + d / 2 + 0.16);
        mb.add('glass', this.mats.glass, gl2);

        // roof
        const rf = new THREE.BoxGeometry(w + 1, 0.5, d + 1);
        rf.translate(x, floorY + h + 0.25, z);
        paintBox(rf, 0x55565c, 0x66676d);
        mb.add('concrete', this.mats.concrete, rf);
        this.collision.addBox(x, floorY + h + 0.25, z, w + 1, 0.5, d + 1, 'building');

        // interior counter
        const cnt = new THREE.BoxGeometry(w * 0.62, 1.1, 0.8);
        cnt.translate(x, floorY + 0.55, z - d * 0.22);
        paintBox(cnt, 0x4a3a2a, 0x6a5a44);
        mb.add('plain', this.mats.plain, cnt);
        this.collision.addBox(x, floorY + 0.55, z - d * 0.22, w * 0.62, 1.1, 0.8, 'prop');

        // shelving along the back
        for (let s = -1; s <= 1; s += 2) {
          const sh = new THREE.BoxGeometry(w * 0.2, 1.8, 0.5);
          sh.translate(x + s * w * 0.3, floorY + 0.9, z - d / 2 + 0.6);
          paintBox(sh, 0x4d5157, 0x5d6167);
          mb.add('plain', this.mats.plain, sh);
        }

        // Interior fill light. Only the couple nearest the player stay enabled
        // (see _updateInteriorLights) so shop lighting costs almost nothing.
        const lamp = new THREE.PointLight(0xffe0b0, 14, 17, 2);
        lamp.position.set(x, floorY + h - 0.8, z);
        lamp.visible = false;
        this.scene.add(lamp);
        this.interiorLights.push(lamp);

        // visible ceiling panel so the light source reads
        const panel = new THREE.Mesh(
          new THREE.PlaneGeometry(w * 0.5, d * 0.3),
          new THREE.MeshBasicMaterial({ color: 0xfff0cc })
        );
        panel.rotation.x = Math.PI / 2;
        panel.position.set(x, floorY + h - 0.12, z);
        this.scene.add(panel);

        // sign board above the door
        signs.push({ x, y: floorY + h + 0.9, z: z + d / 2 + 0.1, w: Math.min(w * 0.85, 9), text: meta.name, color: meta.sign });

        this.shops.push({
          kind: meta.kind, name: meta.name,
          x, z, w, d,
          doorX: x, doorZ: z + d / 2 + 1.5,
          triggerX: x, triggerZ: z - d * 0.05, radius: Math.max(w, d) * 0.42,
        });
      }
    }
    mb.flush(this.scene, { castShadow: true, receiveShadow: true });

    for (const s of signs) {
      const tex = makeSignTexture(s.text, '#0e1219', s.color);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(s.w, s.w * 0.25),
        new THREE.MeshBasicMaterial({ map: tex, transparent: false })
      );
      mesh.position.set(s.x, s.y, s.z);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
    }
  }

  // ================================================================== props
  _buildProps() {
    const rng = makeRng(777);
    const kerbH = CITY.KERB_H;
    const low = this.quality === 'low';
    const scene = this.scene;
    const M = this.mats;

    const plainMat = () => new THREE.MeshLambertMaterial({ color: 0xffffff });

    // ---- batches ---------------------------------------------------------
    const lampPole = new InstancedBatch(new THREE.CylinderGeometry(0.11, 0.14, 7, 6), plainMat(), 1000);
    const lampArm = new InstancedBatch(new THREE.BoxGeometry(1.6, 0.16, 0.16), plainMat(), 1000);
    const lampHead = new InstancedBatch(new THREE.BoxGeometry(0.9, 0.22, 0.45), plainMat(), 1000);
    const lampGlow = new InstancedBatch(new THREE.SphereGeometry(0.42, 6, 5),
      new THREE.MeshBasicMaterial({ color: 0xfff0c8 }), 1000, { castShadow: false, receiveShadow: false });
    // Fake light pool on the tarmac - far cheaper than 900 real point lights.
    const lightPool = new InstancedBatch(circleGeo(6.0),
      new THREE.MeshBasicMaterial({
        map: makeRadialFalloff(), color: 0xffd89a, transparent: true, opacity: 0.5,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }),
      1000, { castShadow: false, receiveShadow: false });

    const tlPole = new InstancedBatch(new THREE.CylinderGeometry(0.1, 0.12, 5.4, 6), plainMat(), 300);
    const tlHead = new InstancedBatch(new THREE.BoxGeometry(0.42, 1.15, 0.34), plainMat(), 300);
    const tlLamp = new InstancedBatch(new THREE.SphereGeometry(0.16, 6, 5),
      new THREE.MeshBasicMaterial({ vertexColors: false }), 300, { castShadow: false, receiveShadow: false });

    const trunk = new InstancedBatch(new THREE.CylinderGeometry(0.22, 0.34, 3.2, 6), plainMat(), 900);
    const canopy = new InstancedBatch(new THREE.IcosahedronGeometry(1, 0), plainMat(), 1800);
    const bush = new InstancedBatch(new THREE.IcosahedronGeometry(0.8, 0), plainMat(), 700);

    const bench = new InstancedBatch(new THREE.BoxGeometry(1.9, 0.45, 0.62), plainMat(), 400);
    const bin = new InstancedBatch(new THREE.CylinderGeometry(0.34, 0.3, 0.95, 8), plainMat(), 500);
    const hydrant = new InstancedBatch(new THREE.CylinderGeometry(0.16, 0.2, 0.8, 6), plainMat(), 400);
    const dumpster = new InstancedBatch(new THREE.BoxGeometry(2.2, 1.3, 1.3), plainMat(), 400);
    const container = new InstancedBatch(new THREE.BoxGeometry(6.1, 2.6, 2.44), plainMat(), 400);
    const crate = new InstancedBatch(new THREE.BoxGeometry(1.2, 1.2, 1.2), plainMat(), 600);
    const barrier = new InstancedBatch(new THREE.BoxGeometry(2.4, 0.9, 0.6), plainMat(), 300);
    const barrel = new InstancedBatch(new THREE.CylinderGeometry(0.4, 0.4, 1.1, 8), plainMat(), 300);
    const rock = new InstancedBatch(new THREE.IcosahedronGeometry(1, 0), plainMat(), 400);
    const signPost = new InstancedBatch(new THREE.CylinderGeometry(0.07, 0.07, 2.6, 5), plainMat(), 500);
    const signPlate = new InstancedBatch(new THREE.BoxGeometry(0.9, 0.55, 0.06), plainMat(), 500);
    const pylon = new InstancedBatch(new THREE.CylinderGeometry(0.3, 0.6, 16, 5), plainMat(), 60);

    const fenceTex = makeCanvasTexture(64, 64, (ctx) => {
      ctx.clearRect(0, 0, 64, 64);
      ctx.strokeStyle = '#aab0b6';
      ctx.lineWidth = 4;
      for (let i = -64; i < 128; i += 14) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 64, 64); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(i, 64); ctx.lineTo(i + 64, 0); ctx.stroke();
      }
    });
    fenceTex.repeat.set(1, 1);
    const fenceMat = new THREE.MeshLambertMaterial({
      map: fenceTex, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, color: 0xb8bec4,
    });
    const fenceBuilder = new MeshBuilder();
    const fencePost = new InstancedBatch(new THREE.CylinderGeometry(0.08, 0.08, 2.3, 5), plainMat(), 1500);

    const addLamp = (x, z, rot) => {
      lampPole.add(x, kerbH + 3.5, z, rot, 1, 1, 1, 0x53565c);
      lampArm.add(x + Math.sin(rot) * 0.8, kerbH + 6.9, z + Math.cos(rot) * 0.8, rot, 1, 1, 1, 0x53565c);
      const hx = x + Math.sin(rot) * 1.55, hz = z + Math.cos(rot) * 1.55;
      lampHead.add(hx, kerbH + 6.8, hz, rot, 1, 1, 1, 0x3d4046);
      const gi = lampGlow.add(hx, kerbH + 6.62, hz, rot);
      const pi = lightPool.add(hx, kerbH + 0.05, hz, 0);
      return { gi, pi };
    };

    // ---- street furniture per block --------------------------------------
    for (const b of this.layout.blocks) {
      const inset = 1.6;
      const sides = [
        { x: b.cx, z: b.padZ0 + inset, rot: Math.PI },      // north edge -> faces -Z
        { x: b.cx, z: b.padZ1 - inset, rot: 0 },
        { x: b.padX0 + inset, z: b.cz, rot: -Math.PI / 2 },
        { x: b.padX1 - inset, z: b.cz, rot: Math.PI / 2 },
      ];
      for (let s = 0; s < sides.length; s++) {
        if (low && s % 2 === 1) continue;
        addLamp(sides[s].x, sides[s].z, sides[s].rot);
      }

      // sidewalk clutter
      const clutter = low ? 1 : 3;
      for (let c = 0; c < clutter; c++) {
        const side = rng.int(0, 3);
        const t = rng.range(0.2, 0.8);
        let px, pz;
        if (side === 0) { px = lerp(b.padX0 + 2, b.padX1 - 2, t); pz = b.padZ0 + 2; }
        else if (side === 1) { px = lerp(b.padX0 + 2, b.padX1 - 2, t); pz = b.padZ1 - 2; }
        else if (side === 2) { px = b.padX0 + 2; pz = lerp(b.padZ0 + 2, b.padZ1 - 2, t); }
        else { px = b.padX1 - 2; pz = lerp(b.padZ0 + 2, b.padZ1 - 2, t); }

        const roll = rng();
        if (roll < 0.3) {
          bench.add(px, kerbH + 0.23, pz, rng.chance(0.5) ? 0 : Math.PI / 2, 1, 1, 1, 0x6b4f33);
          this.collision.addBox(px, kerbH + 0.22, pz, 1.9, 0.45, 0.7, 'prop');
        } else if (roll < 0.6) {
          bin.add(px, kerbH + 0.48, pz, 0, 1, 1, 1, 0x3f4a3c);
          this.collision.addBox(px, kerbH + 0.48, pz, 0.7, 0.95, 0.7, 'prop');
        } else if (roll < 0.72) {
          hydrant.add(px, kerbH + 0.4, pz, 0, 1, 1, 1, 0xc03a2a);
        } else if (roll < 0.82 && b.district !== 'residential') {
          const rot = rng.chance(0.5) ? 0 : Math.PI / 2;
          dumpster.add(px, kerbH + 0.65, pz, rot, 1, 1, 1, rng.pick([0x3f6b4a, 0x6b4a3f, 0x3f4a6b]));
          this.collision.addBox(px, kerbH + 0.65, pz, rot === 0 ? 2.2 : 1.3, 1.3, rot === 0 ? 1.3 : 2.2, 'prop');
        } else {
          signPost.add(px, kerbH + 1.3, pz, 0, 1, 1, 1, 0x6a6e73);
          signPlate.add(px, kerbH + 2.3, pz, rng.range(0, TAU), 1, 1, 1,
            rng.pick([0x2f6fbf, 0xbf3f3f, 0x3f9f5f, 0xcfa53f]));
        }
      }

      // ---- per-block-type dressing ---------------------------------------
      const inX = () => rng.range(b.x0 + 3, b.x1 - 3);
      const inZ = () => rng.range(b.z0 + 3, b.z1 - 3);

      if (b.type === 'park') {
        const n = low ? 6 : 12;
        for (let k = 0; k < n; k++) {
          const x = inX(), z = inZ();
          this._addTree(trunk, canopy, x, z, kerbH, rng);
        }
        for (let k = 0; k < 5; k++) bush.add(inX(), kerbH + 0.5, inZ(), rng.range(0, TAU), 1, rng.range(.7, 1.2), 1, 0x3d6b34);
        for (let k = 0; k < 3; k++) {
          const x = inX(), z = inZ();
          bench.add(x, kerbH + 0.23, z, rng.range(0, TAU), 1, 1, 1, 0x6b4f33);
        }
      } else if (b.type === 'house') {
        for (let k = 0; k < (low ? 2 : 4); k++) this._addTree(trunk, canopy, inX(), inZ(), kerbH, rng);
        for (let k = 0; k < 3; k++) bush.add(inX(), kerbH + 0.45, inZ(), 0, 1, 1, 1, 0x40702f);
      } else if (b.type === 'yard' || b.type === 'mission_yard') {
        this._fenceRect(fenceBuilder, fenceMat, fencePost, b, kerbH);
        const n = rng.int(4, 8);
        for (let k = 0; k < n; k++) {
          const x = inX(), z = inZ();
          const rot = rng.chance(0.5) ? 0 : Math.PI / 2;
          const stack = rng.chance(0.3) ? 2 : 1;
          for (let s = 0; s < stack; s++) {
            container.add(x, kerbH + 1.3 + s * 2.62, z, rot, 1, 1, 1,
              rng.pick([0xc4552f, 0x2f6fa8, 0x3f8f5a, 0xb8a03a, 0x8a4a8a]));
            this.collision.addBox(x, kerbH + 1.3 + s * 2.62,
              z, rot === 0 ? 6.1 : 2.44, 2.6, rot === 0 ? 2.44 : 6.1, 'prop');
          }
        }
        for (let k = 0; k < 6; k++) {
          const x = inX(), z = inZ();
          crate.add(x, kerbH + 0.6, z, rng.range(0, TAU), 1, 1, 1, 0x8a6a42);
          this.collision.addBox(x, kerbH + 0.6, z, 1.3, 1.2, 1.3, 'prop');
        }
        for (let k = 0; k < 4; k++) barrel.add(inX(), kerbH + 0.55, inZ(), 0, 1, 1, 1, rng.pick([0xc03a2a, 0x2a6ac0, 0xc0a02a]));
      } else if (b.type === 'warehouse' || b.type === 'mission_warehouse') {
        for (let k = 0; k < 5; k++) {
          const x = inX(), z = inZ();
          crate.add(x, kerbH + 0.6, z, rng.range(0, TAU), 1, 1, 1, 0x8a6a42);
          this.collision.addBox(x, kerbH + 0.6, z, 1.3, 1.2, 1.3, 'prop');
        }
        for (let k = 0; k < 3; k++) {
          const x = inX(), z = inZ();
          container.add(x, kerbH + 1.3, z, rng.chance(.5) ? 0 : Math.PI / 2, 1, 1, 1, rng.pick([0xc4552f, 0x2f6fa8, 0x3f8f5a]));
          this.collision.addBox(x, kerbH + 1.3, z, 6.1, 2.6, 2.44, 'prop');
        }
        // loading dock
        const dk = new THREE.Mesh(new THREE.BoxGeometry(10, 1.1, 3), new THREE.MeshLambertMaterial({ color: 0x7d7d78 }));
        dk.position.set(b.cx, kerbH + 0.55, b.z1 - 2.5);
        dk.castShadow = dk.receiveShadow = true;
        dk.matrixAutoUpdate = false; dk.updateMatrix();
        scene.add(dk);
        this.collision.addBox(b.cx, kerbH + 0.55, b.z1 - 2.5, 10, 1.1, 3, 'prop');
      } else if (b.type === 'scrub' || b.type === 'ruins') {
        for (let k = 0; k < 7; k++) {
          const s = rng.range(0.6, 2.2);
          const x = inX(), z = inZ();
          rock.add(x, kerbH + s * 0.4, z, rng.range(0, TAU), s, s * 0.7, s, 0x8a8073);
          if (s > 1.3) this.collision.addBox(x, kerbH + s * 0.4, z, s * 1.6, s * 1.4, s * 1.6, 'prop');
        }
        for (let k = 0; k < 8; k++) bush.add(inX(), kerbH + 0.4, inZ(), 0, 1, .7, 1, 0x7a7a4a);
        if (b.type === 'ruins') {
          for (let k = 0; k < 5; k++) barrel.add(inX(), kerbH + 0.55, inZ(), 0, 1, 1, 1, 0x6a5a3a);
        }
      } else if (b.type === 'parking') {
        for (let k = 0; k < 4; k++) {
          const x = inX(), z = inZ();
          barrier.add(x, kerbH + 0.45, z, rng.chance(.5) ? 0 : Math.PI / 2, 1, 1, 1, 0xd0d0c8);
          this.collision.addBox(x, kerbH + 0.45, z, 2.4, 0.9, 0.6, 'prop');
        }
      } else if (b.type === 'plaza') {
        // fountain
        const base = new THREE.Mesh(new THREE.CylinderGeometry(5, 5.4, 0.8, 16),
          new THREE.MeshLambertMaterial({ color: 0x9a9a92 }));
        base.position.set(b.cx, kerbH + 0.4, b.cz);
        base.castShadow = base.receiveShadow = true;
        scene.add(base);
        this.collision.addBox(b.cx, kerbH + 0.4, b.cz, 10, 0.8, 10, 'prop');
        const water = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 0.1, 16),
          new THREE.MeshLambertMaterial({ color: 0x2f6f9a, transparent: true, opacity: 0.8 }));
        water.position.set(b.cx, kerbH + 0.82, b.cz);
        scene.add(water);
        const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.9, 3.4, 8),
          new THREE.MeshLambertMaterial({ color: 0xa8a89e }));
        spire.position.set(b.cx, kerbH + 2.4, b.cz);
        spire.castShadow = true;
        scene.add(spire);
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * TAU;
          this._addTree(trunk, canopy, b.cx + Math.cos(a) * 18, b.cz + Math.sin(a) * 18, kerbH, rng);
          bench.add(b.cx + Math.cos(a) * 9, kerbH + 0.23, b.cz + Math.sin(a) * 9, -a, 1, 1, 1, 0x6b4f33);
        }
      } else if (b.type === 'gas') {
        this._buildGasStation(scene, b, kerbH, rng);
      }

      // roadside trees in residential streets
      if (b.district === 'residential' && !low && rng.chance(0.7)) {
        for (let k = 0; k < 3; k++) {
          const t = rng.range(0.15, 0.85);
          this._addTree(trunk, canopy, lerp(b.padX0 + 2, b.padX1 - 2, t), b.padZ1 - 2.2, kerbH, rng);
        }
      }
    }

    // ---- traffic lights ---------------------------------------------------
    this._lightBatches = { batch: tlLamp, ns: [], ew: [] };
    for (const n of this.layout.nodes) {
      if (!n.light) continue;
      const rwx = roadWidth(n.i) / 2 + 2.2, rwz = roadWidth(n.j) / 2 + 2.2;
      const corners = [
        { x: n.x - rwx, z: n.z - rwz, rot: Math.PI * 0.25, axis: 0 },
        { x: n.x + rwx, z: n.z - rwz, rot: -Math.PI * 0.25, axis: 1 },
        { x: n.x + rwx, z: n.z + rwz, rot: Math.PI * 0.75, axis: 0 },
        { x: n.x - rwx, z: n.z + rwz, rot: -Math.PI * 0.75, axis: 1 },
      ];
      for (const c of corners) {
        tlPole.add(c.x, kerbH + 2.7, c.z, 0, 1, 1, 1, 0x40444a);
        tlHead.add(c.x, kerbH + 5.1, c.z, c.rot, 1, 1, 1, 0x24272c);
        const li = tlLamp.add(c.x, kerbH + 5.1, c.z, c.rot, 1, 1, 1, 0xff3020);
        (c.axis === 0 ? this._lightBatches.ns : this._lightBatches.ew).push(li);
        this.collision.addBox(c.x, kerbH + 2.7, c.z, 0.3, 5.4, 0.3, 'prop');
      }
    }

    // ---- outskirts pylons -------------------------------------------------
    for (let k = 0; k < 14; k++) {
      const side = k % 4;
      const t = rng.range(-520, 520);
      const off = 540;
      const x = side === 0 ? t : side === 1 ? t : side === 2 ? -off : off;
      const z = side === 0 ? -off : side === 1 ? off : t;
      pylon.add(x, 8, z, 0, 1, 1, 1, 0x6a6e72);
      this.collision.addBox(x, 8, z, 1.2, 16, 1.2, 'prop');
    }

    // ---- finalize batches -------------------------------------------------
    const all = [lampPole, lampArm, lampHead, tlPole, tlHead, tlLamp, trunk, canopy, bush,
      bench, bin, hydrant, dumpster, container, crate, barrier, barrel, rock,
      signPost, signPlate, pylon, fencePost];
    for (const b of all) b.finalize(scene);

    lampGlow.finalize(scene);
    lightPool.finalize(scene);
    this.nightOnly.push(lampGlow.mesh, lightPool.mesh);
    lampGlow.mesh.visible = false;
    lightPool.mesh.visible = false;

    fenceBuilder.flush(scene, { castShadow: false, receiveShadow: false });
  }

  _addTree(trunkBatch, canopyBatch, x, z, kerbH, rng) {
    const s = rng.range(0.85, 1.5);
    trunkBatch.add(x, kerbH + 1.6 * s, z, 0, s, s, s, 0x5a4630);
    const green = rng.pick([0x3f6b34, 0x4b7a3c, 0x35602c, 0x577f42]);
    canopyBatch.add(x, kerbH + 3.6 * s, z, rng.range(0, TAU), 1.9 * s, 1.7 * s, 1.9 * s, green);
    canopyBatch.add(x + rng.range(-.5, .5) * s, kerbH + 4.7 * s, z + rng.range(-.5, .5) * s,
      rng.range(0, TAU), 1.35 * s, 1.25 * s, 1.35 * s, green);
    this.collision.addBox(x, kerbH + 1.6 * s, z, 0.6, 3.2 * s, 0.6, 'prop');
  }

  _fenceRect(builder, mat, postBatch, b, kerbH) {
    const H = 2.3;
    const gateW = 8;
    const segs = [
      { x0: b.x0, z0: b.z0, x1: b.x1, z1: b.z0 },
      { x0: b.x0, z0: b.z1, x1: b.x1, z1: b.z1, gate: true },
      { x0: b.x0, z0: b.z0, x1: b.x0, z1: b.z1 },
      { x0: b.x1, z0: b.z0, x1: b.x1, z1: b.z1 },
    ];
    for (const s of segs) {
      const dx = s.x1 - s.x0, dz = s.z1 - s.z0;
      const len = Math.hypot(dx, dz);
      const ang = Math.atan2(dx, dz);
      const parts = s.gate
        ? [{ t0: 0, t1: 0.5 - gateW / (2 * len) }, { t0: 0.5 + gateW / (2 * len), t1: 1 }]
        : [{ t0: 0, t1: 1 }];
      for (const p of parts) {
        const l = len * (p.t1 - p.t0);
        if (l < 0.5) continue;
        const mx = s.x0 + dx * (p.t0 + p.t1) / 2;
        const mz = s.z0 + dz * (p.t0 + p.t1) / 2;
        const g = new THREE.PlaneGeometry(l, H);
        g.rotateY(ang + Math.PI / 2);
        g.translate(mx, kerbH + H / 2, mz);
        const uv = g.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * l / 2.2, uv.getY(i) * H / 2.2);
        builder.add('fence', mat, g);
        this.collision.addBox(mx, kerbH + H / 2, mz,
          Math.abs(dx) > 0.1 ? l : 0.3, H, Math.abs(dz) > 0.1 ? l : 0.3, 'prop');
        const posts = Math.max(2, Math.floor(l / 4));
        for (let k = 0; k <= posts; k++) {
          const t = p.t0 + (p.t1 - p.t0) * (k / posts);
          postBatch.add(s.x0 + dx * t, kerbH + 1.15, s.z0 + dz * t, 0, 1, 1, 1, 0x9aa0a6);
        }
      }
    }
  }

  _buildGasStation(scene, b, kerbH, rng) {
    const cx = b.cx + 8, cz = b.cz;
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(22, 0.7, 14),
      new THREE.MeshLambertMaterial({ color: 0xe4e2da }));
    canopy.position.set(cx, kerbH + 5.4, cz);
    canopy.castShadow = true;
    scene.add(canopy);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(22.2, 0.5, 14.2),
      new THREE.MeshLambertMaterial({ color: 0xd4442a }));
    stripe.position.set(cx, kerbH + 4.95, cz);
    scene.add(stripe);

    for (const sx of [-9.5, 9.5]) {
      for (const sz of [-5.5, 5.5]) {
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 5.4, 8),
          new THREE.MeshLambertMaterial({ color: 0xc8c6be }));
        p.position.set(cx + sx, kerbH + 2.7, cz + sz);
        p.castShadow = true;
        scene.add(p);
        this.collision.addBox(cx + sx, kerbH + 2.7, cz + sz, 0.7, 5.4, 0.7, 'prop');
      }
    }
    for (const sz of [-3.5, 3.5]) {
      const pump = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.9, 0.7),
        new THREE.MeshLambertMaterial({ color: 0xd8563a }));
      pump.position.set(cx, kerbH + 0.95, cz + sz);
      pump.castShadow = true;
      scene.add(pump);
      this.collision.addBox(cx, kerbH + 0.95, cz + sz, 1.2, 1.9, 0.7, 'prop');
      // marked as explosive fuel for the effects system
      this.game.explosiveProps?.push({ x: cx, y: kerbH + 1, z: cz + sz, r: 1.4, used: false });
    }
  }

  // ================================================================= bounds
  _buildBounds() {
    const L = 630, H = 40;
    this.collision.addBox(0, H / 2, -L, L * 2, H, 4, 'bounds');
    this.collision.addBox(0, H / 2, L, L * 2, H, 4, 'bounds');
    this.collision.addBox(-L, H / 2, 0, 4, H, L * 2, 'bounds');
    this.collision.addBox(L, H / 2, 0, 4, H, L * 2, 'bounds');

    // Visual edge: a low wall so the boundary reads as intentional.
    const mat = new THREE.MeshLambertMaterial({ color: 0x55565c });
    const geos = [
      new THREE.BoxGeometry(L * 2, 2.4, 1.2), new THREE.BoxGeometry(L * 2, 2.4, 1.2),
      new THREE.BoxGeometry(1.2, 2.4, L * 2), new THREE.BoxGeometry(1.2, 2.4, L * 2),
    ];
    const posArr = [[0, -L], [0, L], [-L, 0], [L, 0]];
    geos.forEach((g, k) => {
      const m = new THREE.Mesh(g, mat);
      m.position.set(posArr[k][0], 1.2, posArr[k][1]);
      m.matrixAutoUpdate = false; m.updateMatrix();
      m.receiveShadow = true;
      this.scene.add(m);
    });
  }

  // =================================================================== map
  _buildMapCanvas() {
    const S = 1024;
    const cv = document.createElement('canvas');
    cv.width = S; cv.height = S;
    const ctx = cv.getContext('2d');
    const w2c = (v) => (v + CITY.HALF) * S / (CITY.HALF * 2);

    ctx.fillStyle = '#0d1017';
    ctx.fillRect(0, 0, S, S);

    // district tints
    for (const b of this.layout.blocks) {
      const col = {
        downtown: '#1b2130', residential: '#1a2418', industrial: '#241f19', outskirts: '#20201a',
      }[b.district] || '#1a1d24';
      ctx.fillStyle = col;
      ctx.fillRect(w2c(b.padX0), w2c(b.padZ0), w2c(b.padX1) - w2c(b.padX0), w2c(b.padZ1) - w2c(b.padZ0));
    }
    // buildings
    ctx.fillStyle = '#39414f';
    for (const b of this.layout.blocks) {
      for (const bd of b.buildings) {
        ctx.fillRect(w2c(bd.x - bd.w / 2), w2c(bd.z - bd.d / 2),
          (bd.w) * S / (CITY.HALF * 2), (bd.d) * S / (CITY.HALF * 2));
      }
    }
    // roads
    for (let i = 0; i < CITY.LINES; i++) {
      const rw = roadWidth(i) * S / (CITY.HALF * 2);
      ctx.fillStyle = '#4a4f5c';
      ctx.fillRect(w2c(lineAt(i)) - rw / 2, 0, rw, S);
      ctx.fillRect(0, w2c(lineAt(i)) - rw / 2, S, rw);
    }
    this.mapCanvas = cv;
    this.mapToCanvas = w2c;
  }

  // ================================================================ update
  update(dt, playerPos) {
    this.dayTime = (this.dayTime + dt * this.daySpeed) % 24;
    const ang = ((this.dayTime - 6) / 24) * TAU;
    const elev = Math.sin(ang);
    const sx = Math.cos(ang);

    const night = clamp((0.1 - elev) / 0.34, 0, 1);
    this.nightFactor = night;

    // sun / moon direction
    const dir = this._sunDir.set(sx * 0.8, Math.max(elev, -0.35), 0.42).normalize();
    this.sun.position.copy(dir).multiplyScalar(240);
    if (playerPos) {
      this.sun.position.add(playerPos);
      this.sun.target.position.copy(playerPos);
      this.sun.target.updateMatrixWorld();
    }
    const dayI = clamp(elev * 2.4, 0, 1);
    this.sun.intensity = 0.12 + dayI * 2.35;
    this.sun.color.setRGB(1, lerp(0.72, 0.96, dayI), lerp(0.5, 0.86, dayI));

    // Sky fill keeps shadowed faces readable instead of crushing them to black.
    this.hemi.intensity = lerp(0.30, 1.05, dayI);
    this.ambient.intensity = lerp(0.20, 0.28, dayI);

    // sky + fog colours
    const dusk = clamp(1 - Math.abs(elev) * 6, 0, 1);
    const top = this._cTop.copy(this._DAY_TOP).lerp(this._NIGHT_TOP, night);
    const hor = this._cHor.copy(this._DAY_HOR).lerp(this._NIGHT_HOR, night).lerp(this._DUSK_HOR, dusk * 0.75);
    this.skyUniforms.topColor.value.copy(top);
    this.skyUniforms.horizonColor.value.copy(hor);
    this.skyUniforms.sunDir.value.copy(dir);
    this.skyUniforms.sunColor.value.setRGB(1, lerp(0.55, 0.95, dayI), lerp(0.3, 0.8, dayI));
    if (this.scene.fog) {
      this.scene.fog.color.copy(hor);
      this.scene.fog.near = lerp(60, 140, dayI);
    }
    this.stars.material.opacity = clamp(night * 1.1 - 0.15, 0, 0.9);

    this.mats.setNightFactor(night);
    const lightsOn = night > 0.25;
    for (const o of this.nightOnly) if (o.visible !== lightsOn) o.visible = lightsOn;

    this._updateInteriorLights(playerPos);

    // ---- traffic light cycle --------------------------------------------
    this._phaseTimer += dt;
    if (this._phaseTimer > 11) {
      this._phaseTimer = 0;
      this.trafficPhase = this.trafficPhase === 0 ? 1 : 0;
      this._applyTrafficLights();
    }
  }

  /** Keep at most two shop lights live - invisible lights cost nothing. */
  _updateInteriorLights(playerPos) {
    if (!playerPos) return;
    let enabled = 0;
    for (const l of this.interiorLights) {
      const near = enabled < 2 &&
        Math.abs(l.position.x - playerPos.x) < 26 && Math.abs(l.position.z - playerPos.z) < 26;
      if (near) enabled++;
      if (l.visible !== near) l.visible = near;
    }
  }

  _applyTrafficLights() {
    const lb = this._lightBatches;
    if (!lb) return;
    const nsGreen = this.trafficPhase === 0;
    for (const i of lb.ns) lb.batch.setColorAt(i, nsGreen ? 0x2fe04a : 0xff3020);
    for (const i of lb.ew) lb.batch.setColorAt(i, nsGreen ? 0xff3020 : 0x2fe04a);
  }

  /** Is this node's crossing green for a car travelling along the given axis? */
  isGreen(node, axis) {
    if (!node.light) return true;
    return this.trafficPhase === (axis === 0 ? 0 : 1);
  }

  get hour() { return this.dayTime; }
}

/** Colour a non-box geometry (cones, cylinders) for the shared vertexColors material. */
function paintBoxGeneric(geo, color) {
  const count = geo.attributes.position.count;
  const colors = new Float32Array(count * 3);
  const c = new THREE.Color(color);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** A flat disc lying in the XZ plane (used for lamp light pools). */
function circleGeo(r) {
  const g = new THREE.CircleGeometry(r, 14);
  g.rotateX(-Math.PI / 2);
  return g;
}

/** Soft radial gradient so light pools fade out instead of ending in a hard rim. */
function makeRadialFalloff() {
  return makeCanvasTexture(64, 64, (ctx, w, h) => {
    const grd = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, '#ffffff');
    grd.addColorStop(0.35, '#a09070');
    grd.addColorStop(1, '#000000');
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, w, h);
  });
}
