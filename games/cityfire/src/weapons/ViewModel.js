// Procedural first-person weapon models plus all their animation.
// Everything is boxes and cylinders - no external models required.
import * as THREE from 'three';
import { damp, clamp, lerp, rand } from '../core/Utils.js';

/**
 * The view model always faces away from the sun, so scene lighting alone leaves
 * it a black silhouette. Each part carries a strong emissive floor derived from
 * its own colour: it stays readable in any lighting without looking unlit.
 */
const wm = (color, emissiveScale = 0.55) => new THREE.MeshLambertMaterial({
  color,
  emissive: new THREE.Color(color).multiplyScalar(emissiveScale),
});
const MAT = {
  body: wm(0x5b6169),
  dark: wm(0x3a4046),
  metal: wm(0x969ea7),
  wood: wm(0x8a6238),
  accent: wm(0xa06a33),
  sight: new THREE.MeshBasicMaterial({ color: 0x50ff90 }),
};

function box(w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  return m;
}
function tube(r1, r2, len, mat, x = 0, y = 0, z = 0, rx = Math.PI / 2) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, len, 8), mat);
  m.position.set(x, y, z);
  m.rotation.x = rx;
  return m;
}

/** Builds one weapon's mesh group. Returns { group, muzzle, magazine, slide }. */
function buildWeapon(id) {
  const g = new THREE.Group();
  let muzzle = new THREE.Object3D();
  let magazine = null, slide = null, pump = null;

  if (id === 'pistol') {
    g.add(box(0.075, 0.095, 0.30, MAT.body, 0, 0, -0.06));       // frame
    slide = box(0.08, 0.075, 0.32, MAT.dark, 0, 0.055, -0.07);
    g.add(slide);
    g.add(box(0.07, 0.16, 0.10, MAT.body, 0, -0.115, 0.045, 0.22));  // grip
    magazine = box(0.055, 0.12, 0.075, MAT.metal, 0, -0.13, 0.045, 0.22);
    g.add(magazine);
    g.add(box(0.03, 0.055, 0.045, MAT.dark, 0, -0.05, -0.01));       // trigger guard
    g.add(box(0.012, 0.018, 0.012, MAT.sight, 0, 0.10, -0.21));      // front sight
    muzzle.position.set(0, 0.055, -0.235);
  } else if (id === 'smg') {
    g.add(box(0.085, 0.11, 0.42, MAT.body, 0, 0, -0.08));
    slide = box(0.06, 0.05, 0.16, MAT.dark, 0, 0.075, -0.10);
    g.add(slide);
    g.add(tube(0.018, 0.018, 0.20, MAT.dark, 0, 0.01, -0.36));
    g.add(box(0.065, 0.15, 0.085, MAT.body, 0, -0.12, 0.06, 0.16));  // grip
    magazine = box(0.05, 0.20, 0.09, MAT.dark, 0, -0.15, -0.05, -0.06);
    g.add(magazine);
    g.add(box(0.05, 0.06, 0.20, MAT.dark, 0, 0.01, 0.22));           // stock
    g.add(box(0.055, 0.04, 0.12, MAT.metal, 0, -0.075, -0.20));      // fore grip
    g.add(box(0.014, 0.02, 0.014, MAT.sight, 0, 0.105, -0.28));
    muzzle.position.set(0, 0.01, -0.47);
  } else if (id === 'rifle') {
    g.add(box(0.085, 0.115, 0.52, MAT.body, 0, 0, -0.12));
    slide = box(0.07, 0.05, 0.18, MAT.dark, 0, 0.08, -0.10);
    g.add(slide);
    g.add(tube(0.02, 0.02, 0.34, MAT.dark, 0, 0.015, -0.52));
    g.add(box(0.05, 0.045, 0.06, MAT.dark, 0, 0.015, -0.70));        // muzzle brake
    g.add(box(0.07, 0.155, 0.09, MAT.wood, 0, -0.125, 0.09, 0.18));  // grip
    magazine = box(0.055, 0.24, 0.11, MAT.accent, 0, -0.17, -0.06, -0.22);
    g.add(magazine);
    g.add(box(0.06, 0.09, 0.26, MAT.wood, 0, -0.01, 0.30));          // stock
    g.add(box(0.085, 0.07, 0.20, MAT.wood, 0, -0.065, -0.30));       // handguard
    g.add(box(0.02, 0.05, 0.02, MAT.metal, 0, 0.12, -0.36));         // front post
    g.add(box(0.016, 0.022, 0.016, MAT.sight, 0, 0.115, 0.02));      // rear notch
    muzzle.position.set(0, 0.015, -0.74);
  } else { // shotgun
    g.add(box(0.09, 0.10, 0.44, MAT.body, 0, 0, -0.10));
    g.add(tube(0.026, 0.026, 0.52, MAT.dark, 0, 0.03, -0.42));       // barrel
    g.add(tube(0.020, 0.020, 0.44, MAT.metal, 0, -0.015, -0.38));    // mag tube
    pump = box(0.075, 0.075, 0.16, MAT.wood, 0, -0.012, -0.32);
    g.add(pump);
    g.add(box(0.07, 0.15, 0.09, MAT.wood, 0, -0.11, 0.07, 0.2));     // grip
    g.add(box(0.065, 0.10, 0.28, MAT.wood, 0, -0.02, 0.28));         // stock
    g.add(box(0.014, 0.022, 0.014, MAT.sight, 0, 0.075, -0.62));
    magazine = pump;
    muzzle.position.set(0, 0.03, -0.70);
  }

  g.add(muzzle);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
  return { group: g, muzzle, magazine, slide, pump };
}

export class ViewModel {
  constructor(game) {
    this.game = game;
    this.root = new THREE.Group();
    this.root.name = 'viewmodel';
    this.root.scale.setScalar(0.9);
    // Attached to the camera so it inherits look rotation for free.
    game.camera.add(this.root);

    // Render after the world with a cleared depth buffer would be ideal;
    // keeping the model small and close avoids most clipping instead.
    this.root.renderOrder = 10;

    this.models = {};
    this.current = null;

    // Hip position is angled inward so the weapon reads as a three-quarter
    // silhouette instead of a flat slab seen end-on.
    this.basePos = new THREE.Vector3(0.235, -0.215, -0.50);
    this.adsPos = new THREE.Vector3(0, -0.066, -0.34);
    this.lowerPos = new THREE.Vector3(0.26, -0.56, -0.40);
    this.baseYaw = -0.14;
    this.basePitch = 0.035;

    this.pos = this.basePos.clone();
    this.rot = new THREE.Vector3();

    this.kick = 0;          // backward kick from firing
    this.kickVel = 0;
    this.pitchKick = 0;
    this.pitchKickVel = 0;
    this.swayX = 0; this.swayY = 0;
    this.bobT = 0;
    this.reloadT = 0;       // 0..1 progress
    this.reloading = false;
    this.switchT = 1;       // 1 = fully raised
    this.adsBlend = 0;
    this.wallBlend = 0;

    this.muzzleWorld = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
  }

  setWeapon(id) {
    if (this.current === id) return;
    if (this.current && this.models[this.current]) this.models[this.current].group.visible = false;
    if (!this.models[id]) {
      const built = buildWeapon(id);
      this.models[id] = built;
      this.root.add(built.group);
    }
    this.current = id;
    this.models[id].group.visible = true;
  }

  get model() { return this.current ? this.models[this.current] : null; }

  onFire(def) {
    this.kickVel -= def.kick * 26;
    this.pitchKickVel -= def.kick * 34;
    const m = this.model;
    if (m?.slide) m.slide.position.z = 0.045 + (m.slide.userData.z0 ?? 0);
  }

  startReload() { this.reloading = true; this.reloadT = 0; }
  endReload() { this.reloading = false; this.reloadT = 0; }
  startSwitch() { this.switchT = 0; }

  /** World position of the muzzle - used for flashes and tracer origins. */
  getMuzzlePosition(out = this.muzzleWorld) {
    const m = this.model;
    if (!m) return out.copy(this.game.camera.position);
    // Firing can happen before the renderer refreshes world matrices.
    m.muzzle.updateWorldMatrix(true, false);
    out.setFromMatrixPosition(m.muzzle.matrixWorld);
    return out;
  }

  update(dt, ctx) {
    const { player, aiming, moving, speed, lookDX, lookDY, reloadProgress } = ctx;

    // ---- springs ---------------------------------------------------------
    this.kickVel += (-this.kick * 300 - this.kickVel * 26) * dt;
    this.kick += this.kickVel * dt;
    this.pitchKickVel += (-this.pitchKick * 300 - this.pitchKickVel * 24) * dt;
    this.pitchKick += this.pitchKickVel * dt;

    // ---- sway from mouse movement ---------------------------------------
    this.swayX = damp(this.swayX, clamp(-lookDX * 3.2, -0.06, 0.06), 9, dt);
    this.swayY = damp(this.swayY, clamp(lookDY * 3.2, -0.06, 0.06), 9, dt);

    // ---- walk bob --------------------------------------------------------
    this.bobT += dt * (5.5 + speed * 1.05);
    const bobStrength = clamp(speed / 8, 0, 1) * (moving ? 1 : 0) * (1 - this.adsBlend * 0.75);
    const bobX = Math.cos(this.bobT) * 0.022 * bobStrength;
    const bobY = Math.abs(Math.sin(this.bobT)) * -0.018 * bobStrength;
    const bobRoll = Math.cos(this.bobT) * 0.03 * bobStrength;

    // ---- ADS blend -------------------------------------------------------
    this.adsBlend = damp(this.adsBlend, aiming ? 1 : 0, 14, dt);

    // ---- switch (lower/raise) -------------------------------------------
    this.switchT = Math.min(1, this.switchT + dt * 3.6);
    const switchDrop = (1 - easeOutCubic(this.switchT)) * 0.42;

    // ---- wall avoidance --------------------------------------------------
    const col = this.game.world?.collision;
    let wallNear = 0;
    if (col && player && !player.inVehicle) {
      const eye = player.eyePosition;
      const dir = player.getLookDirection(this._tmp);
      const r = col.raycast(eye, dir, 1.15);
      if (r.hit) wallNear = clamp(1 - r.dist / 1.15, 0, 1);
    }
    this.wallBlend = damp(this.wallBlend, wallNear, 12, dt);

    // ---- reload animation ------------------------------------------------
    let reloadDrop = 0, reloadRoll = 0, magDrop = 0;
    if (this.reloading) {
      const t = clamp(reloadProgress, 0, 1);
      const curve = Math.sin(t * Math.PI);
      reloadDrop = curve * 0.20;
      reloadRoll = curve * 0.55;
      magDrop = t < 0.45 ? (t / 0.45) : Math.max(0, 1 - (t - 0.45) / 0.35);
    }
    const m = this.model;
    if (m?.magazine) {
      const base = m.magazine.userData.baseY ?? (m.magazine.userData.baseY = m.magazine.position.y);
      m.magazine.position.y = base - magDrop * 0.18;
      m.magazine.visible = magDrop < 0.92;
    }
    if (m?.slide) {
      const z0 = m.slide.userData.z0 ?? (m.slide.userData.z0 = m.slide.position.z);
      m.slide.position.z = damp(m.slide.position.z, z0, 26, dt);
    }
    if (m?.pump && this.current === 'shotgun') {
      const p0 = m.pump.userData.z0 ?? (m.pump.userData.z0 = m.pump.position.z);
      const pumpAnim = this.reloading ? Math.sin(clamp(reloadProgress, 0, 1) * Math.PI * 3) * 0.06 : 0;
      m.pump.position.z = p0 + Math.abs(pumpAnim);
    }

    // ---- compose ---------------------------------------------------------
    const target = this._tmp.copy(this.basePos).lerp(this.adsPos, this.adsBlend);
    const lower = this.lowerPos;
    const wall = this.wallBlend * (1 - this.adsBlend * 0.5);

    this.pos.x = damp(this.pos.x, target.x, 18, dt);
    this.pos.y = damp(this.pos.y, target.y, 18, dt);
    this.pos.z = damp(this.pos.z, target.z, 18, dt);

    this.root.position.set(
      this.pos.x + bobX + this.swayX + lerp(0, lower.x - target.x, wall),
      this.pos.y + bobY + this.swayY - switchDrop - reloadDrop + lerp(0, lower.y - target.y, wall),
      this.pos.z + this.kick + lerp(0, lower.z - target.z, wall)
    );
    // The inward angle straightens out as the sights come up.
    const aim = 1 - this.adsBlend;
    this.root.rotation.set(
      this.basePitch * aim + this.pitchKick + this.swayY * 1.4 - reloadDrop * 1.2 - wall * 0.5,
      this.baseYaw * aim - this.swayX * 2.0 + reloadRoll * 0.5 + wall * 0.35,
      bobRoll + this.swayX * 1.2 + reloadRoll
    );
  }
}

function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
