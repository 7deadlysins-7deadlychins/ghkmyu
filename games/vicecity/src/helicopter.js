import * as THREE from "three";
import { TAU } from "./utils.js";

// Ambient, non-interactive flying helicopter that orbits a horizontal
// circle above the city. There is no collision; just a moving prop with
// spinning rotors and a blinking nav light underneath.
//
// Coordinate convention matches Vehicle / Motorcycle:
//   forward = (-sin(heading), 0, -cos(heading)), so 0 = facing -Z.
//
// Orbit parameterization: angle θ around the city center, position
// (R·cosθ, alt, R·sinθ). Direction of motion is (-sinθ, 0, cosθ), which
// in the bike/car convention corresponds to heading h = π − θ.

// ---- Shared, lazy-initialized geometry & material caches ----
// Every Helicopter shares these so that N helicopters cost ~1× geometry/material
// upload instead of N×. Body color varies per helicopter so its material is
// cached in a separate per-color map.
let SHARED_GEO = null;
let SHARED_MAT = null;
const BODY_MATS = new Map();

function getSharedGeo() {
  if (SHARED_GEO) return SHARED_GEO;
  SHARED_GEO = {
    body: new THREE.CapsuleGeometry(0.7, 1.5, 3, 6),
    canopy: new THREE.SphereGeometry(0.55, 8, 6, 0, TAU, 0, Math.PI / 2),
    mast: new THREE.CylinderGeometry(0.08, 0.08, 0.4, 6),
    blade: new THREE.BoxGeometry(6.0, 0.06, 0.22),
    hub: new THREE.CylinderGeometry(0.18, 0.18, 0.12, 6),
    tailBoom: new THREE.CylinderGeometry(0.15, 0.1, 3.0, 6),
    tailFin: new THREE.BoxGeometry(0.08, 0.55, 0.55),
    tBlade: new THREE.BoxGeometry(0.05, 1.0, 0.08),
    skid: new THREE.BoxGeometry(0.12, 0.12, 2.6),
    strut: new THREE.BoxGeometry(0.08, 0.55, 0.08),
    nav: new THREE.SphereGeometry(0.13, 6, 4),
  };
  return SHARED_GEO;
}

function getSharedMat() {
  if (SHARED_MAT) return SHARED_MAT;
  SHARED_MAT = {
    dark: new THREE.MeshStandardMaterial({
      color: 0x1a1a22,
      roughness: 0.55,
      metalness: 0.4,
    }),
    chrome: new THREE.MeshStandardMaterial({
      color: 0xbfbfd1,
      metalness: 0.9,
      roughness: 0.22,
    }),
    glass: new THREE.MeshStandardMaterial({
      color: 0x0a1820,
      metalness: 0.7,
      roughness: 0.15,
      transparent: true,
      opacity: 0.55,
    }),
    // Emissive (non-light) nav marker. NOT a real THREE.Light — just a
    // tone-mapped-off basic material we toggle visibility on every ~0.6s.
    nav: new THREE.MeshBasicMaterial({
      color: 0xff2233,
      toneMapped: false,
    }),
  };
  return SHARED_MAT;
}

function getBodyMat(color) {
  let m = BODY_MATS.get(color);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      metalness: 0.45,
      roughness: 0.4,
    });
    BODY_MATS.set(color, m);
  }
  return m;
}

export class Helicopter {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.altitude = opts.altitude ?? 80;
    this.radius = opts.radius ?? 220;
    this.speed = opts.speed ?? 22; // linear m/s along the orbit
    this.angle = opts.startAngle ?? 0;
    this.color = opts.color ?? 0xff5fa2;

    this._navTimer = 0;
    this._navOn = true;

    this._build();
    scene.add(this.group);
    this._updateTransform();
  }

  _build() {
    const GEO = getSharedGeo();
    const MAT = getSharedMat();
    const bodyMat = getBodyMat(this.color);

    const g = new THREE.Group();

    // ===== Body (capsule rotated to lie along Z, tilted slightly nose-down) =====
    const body = new THREE.Group();

    const bodyMesh = new THREE.Mesh(GEO.body, bodyMat);
    bodyMesh.rotation.x = Math.PI / 2; // capsule axis Y -> Z
    body.add(bodyMesh);

    // Cockpit canopy (hemisphere) perched on the top-front of the body.
    const canopy = new THREE.Mesh(GEO.canopy, MAT.glass);
    canopy.position.set(0, 0.6, -0.7);
    canopy.scale.set(1.0, 0.65, 1.3);
    body.add(canopy);

    body.rotation.x = -0.08; // forward-flight nose-down
    g.add(body);

    // ===== Main rotor mast + rotor =====
    const mast = new THREE.Mesh(GEO.mast, MAT.chrome);
    mast.position.set(0, 0.95, 0);
    g.add(mast);

    this.mainRotor = new THREE.Group();
    this.mainRotor.position.set(0, 1.18, 0);
    const blade1 = new THREE.Mesh(GEO.blade, MAT.dark);
    this.mainRotor.add(blade1);
    const blade2 = new THREE.Mesh(GEO.blade, MAT.dark);
    blade2.rotation.y = Math.PI / 2;
    this.mainRotor.add(blade2);
    const hub = new THREE.Mesh(GEO.hub, MAT.chrome);
    this.mainRotor.add(hub);
    g.add(this.mainRotor);

    // ===== Tail boom =====
    const tailBoom = new THREE.Mesh(GEO.tailBoom, bodyMat);
    tailBoom.rotation.x = Math.PI / 2; // axis along Z, pointing rearward
    tailBoom.position.set(0, 0.2, 2.6);
    g.add(tailBoom);

    // Vertical stabilizer at the tail tip (visual prop for the rotor).
    const tailFin = new THREE.Mesh(GEO.tailFin, bodyMat);
    tailFin.position.set(0, 0.55, 4.0);
    g.add(tailFin);

    // ===== Tail rotor (single thin blade mounted on the side of the tail) =====
    this.tailRotor = new THREE.Group();
    this.tailRotor.position.set(0.22, 0.5, 4.0);
    const tBlade = new THREE.Mesh(GEO.tBlade, MAT.dark);
    this.tailRotor.add(tBlade);
    g.add(this.tailRotor);

    // ===== Landing skids + struts (box geometry; cheap, no rounded sides) =====
    for (const side of [-1, 1]) {
      const skid = new THREE.Mesh(GEO.skid, MAT.chrome);
      skid.position.set(side * 0.7, -0.85, 0.1);
      g.add(skid);

      for (const z of [-0.7, 0.7]) {
        const strut = new THREE.Mesh(GEO.strut, MAT.chrome);
        strut.position.set(side * 0.55, -0.55, z);
        strut.rotation.z = side * 0.22;
        g.add(strut);
      }
    }

    // ===== Blinking red nav light underneath =====
    // Emissive mesh only — NOT a SpotLight/PointLight. Visibility toggles in
    // update() every ~0.6s for the blink without adding a real light source.
    this.navLight = new THREE.Mesh(GEO.nav, MAT.nav);
    this.navLight.position.set(0, -0.75, 0.4);
    g.add(this.navLight);

    // Helicopters are tiny silhouettes at altitude — shadows are imperceptible
    // but expensive (extra render pass through the shadow camera). Default for
    // every Object3D is castShadow=false / receiveShadow=false; we never opt
    // any of the meshes above into shadows.

    this.group = g;
  }

  _updateTransform() {
    const cx = Math.cos(this.angle) * this.radius;
    const cz = Math.sin(this.angle) * this.radius;
    this.group.position.set(cx, this.altitude, cz);
    // Heading that makes the bike/car forward vector (-sin h, 0, -cos h)
    // align with the circle's tangent (-sin θ, 0, cos θ).
    this.group.rotation.y = Math.PI - this.angle;
  }

  // Hot path. Intentionally allocation-free — every value below is a plain
  // number or a mutation of an existing object. No new Vector3 / Euler / etc.
  update(dt) {
    // Angular velocity for constant linear speed along the orbit.
    const omega = this.speed / this.radius;
    this.angle += omega * dt;
    if (this.angle > TAU) this.angle -= TAU;
    if (this.angle < 0) this.angle += TAU;

    this._updateTransform();

    // Rotors spin fast — main on its vertical Y axis, tail on its own X axis.
    this.mainRotor.rotation.y += dt * 30;
    this.tailRotor.rotation.x += dt * 40;

    // Blink the red belly light every ~0.6s.
    this._navTimer += dt;
    if (this._navTimer >= 0.6) {
      this._navTimer = 0;
      this._navOn = !this._navOn;
      this.navLight.visible = this._navOn;
    }
  }
}

const PATROL_COLORS = [0xff5fa2, 0x20e9ff, 0xff8a3d, 0xb24bff, 0xffe85c];

// Spawns `count` helicopters orbiting at staggered angles/altitudes/radii so
// they never bunch up. Returns a tiny controller the game can `.update(dt)`
// once per frame. All helicopters share geometries + non-body materials via
// the module-level caches; only body color is per-instance.
export function createHelicopterPatrol(scene, count = 1) {
  const helicopters = [];
  for (let i = 0; i < count; i++) {
    const heli = new Helicopter(scene, {
      altitude: 70 + i * 12,
      radius: 200 + i * 25,
      speed: 18 + i * 3,
      startAngle: (i / Math.max(1, count)) * TAU,
      color: PATROL_COLORS[i % PATROL_COLORS.length],
    });
    helicopters.push(heli);
  }
  return {
    helicopters,
    update(dt) {
      for (const h of helicopters) h.update(dt);
    },
  };
}
