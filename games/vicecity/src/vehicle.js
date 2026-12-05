/**
 * vehicle.js - Drivable cars and ambient traffic.
 *
 * Defines the player-drivable Vehicle (bicycle-model steering, throttle/brake,
 * building collision, wheel spin and body lean) plus the TrafficCar subclass
 * that auto-cruises a fixed lane. All instances share one pool of geometries
 * and materials (body paint keyed per color) to keep draw calls low.
 */
import * as THREE from "three";
import { clamp, damp, dampAngle, lerp, pick, rand, resolveCircleAabb } from "./utils.js";

export const CAR_COLORS = [
  0xff3ea5, // hot pink
  0xff5fa2,
  0x20e9ff, // cyan
  0xb24bff, // purple
  0xfff2c2, // cream
  0xffe85c, // yellow
  0xff8a3d, // orange
  0xffffff,
  0x111111,
  0x4cd964,
];

const HALF_W = 0.95;
const HALF_L = 2.1;
const CAR_RADIUS = 2.2; // approx circumscribed for AABB resolution

// ---------------------------------------------------------------------------
// Shared GPU resources.
//
// Every Vehicle/TrafficCar instance reaches into this lazy-initialized
// singleton for its geometries and most of its materials. With ~30+ cars in
// the scene this collapses ~13 distinct THREE materials × N cars down to
// ~13 total, drastically reducing GPU state changes, program hits, and
// material/buffer memory.
//
// Body paint is the only per-color material (keyed in `bodyMats` so that two
// pink cars share one material). Wheel/trim/glass use cheap MeshLambert
// (no PBR roughness/metalness sampling); only the body and the emissive
// head/tail lights keep MeshStandardMaterial.
// ---------------------------------------------------------------------------
let _shared = null;
function getShared() {
  if (_shared) return _shared;
  const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.35, 10);
  wheelGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.36, 6);
  rimGeo.rotateZ(Math.PI / 2);
  _shared = {
    chassisGeo: new THREE.BoxGeometry(1.9, 0.55, 4.2),
    cabinGeo: new THREE.BoxGeometry(1.65, 0.6, 2.2),
    cabinGeoConv: new THREE.BoxGeometry(1.65, 0.35, 2.2),
    // Single windshield geo as a height compromise between cabin variants.
    wsGeo: new THREE.BoxGeometry(1.55, 0.4, 0.05),
    trimGeo: new THREE.BoxGeometry(2.0, 0.06, 4.3),
    headlightGeo: new THREE.BoxGeometry(0.45, 0.18, 0.05),
    taillightGeo: new THREE.BoxGeometry(0.55, 0.14, 0.05),
    wheelGeo,
    rimGeo,
    trimMat: new THREE.MeshLambertMaterial({ color: 0x111111 }),
    glassMat: new THREE.MeshLambertMaterial({
      color: 0x0a1a2a,
      transparent: true,
      opacity: 0.6,
    }),
    wheelMat: new THREE.MeshLambertMaterial({ color: 0x111111 }),
    rimMat: new THREE.MeshLambertMaterial({ color: 0xbfbfd1 }),
    lightMat: new THREE.MeshStandardMaterial({
      color: 0xfff2c2,
      emissive: 0xfff2c2,
      emissiveIntensity: 0.8,
    }),
    tailMat: new THREE.MeshStandardMaterial({
      color: 0xff2f2f,
      emissive: 0xff2f2f,
      emissiveIntensity: 0.8,
    }),
    bodyMats: new Map(), // color -> shared MeshStandardMaterial
  };
  return _shared;
}

function getBodyMat(color) {
  const s = getShared();
  let m = s.bodyMats.get(color);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      metalness: 0.55,
      roughness: 0.35,
    });
    s.bodyMats.set(color, m);
  }
  return m;
}

export class Vehicle {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.color = opts.color ?? pick(CAR_COLORS);
    this.position = new THREE.Vector3(opts.x ?? 0, 0.5, opts.z ?? 0);
    this.velocity = new THREE.Vector3();
    this.heading = opts.heading ?? 0; // yaw radians; 0 = facing -Z
    this.speed = 0; // forward-signed scalar speed (m/s)
    this.steer = 0; // current steer angle radians (-MAX..MAX)

    this.maxFwdSpeed = 36; // ~80 mph
    this.maxRevSpeed = 12;
    this.engineAccel = 16;
    this.brakeDecel = 28;
    this.coastDecel = 6;
    this.steerMax = 0.55;
    this.steerSpeed = 4.0;
    this.wheelbase = 3.2;
    this.gripAtRest = 14;
    this.gripAtSpeed = 6;

    this.driver = null;
    this.aiPath = null;
    this.kind = opts.kind ?? "convertible";

    this._tmpV = new THREE.Vector3();
    this._build();
    scene.add(this.group);
  }

  _build() {
    const s = getShared();
    const bodyMat = getBodyMat(this.color);

    const g = new THREE.Group();
    g.position.copy(this.position);
    g.rotation.y = this.heading;

    // Chassis — the single mesh that still casts a shadow on the player car
    // (subclasses turn this off for ambient traffic).
    const chassis = new THREE.Mesh(s.chassisGeo, bodyMat);
    chassis.position.y = 0.55;
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    g.add(chassis);
    this._chassisMesh = chassis;

    // Cabin — lower box for convertible kinds, otherwise a full roof.
    const isConv = this.kind === "convertible";
    const cabinH = isConv ? 0.35 : 0.6;
    const cabin = new THREE.Mesh(isConv ? s.cabinGeoConv : s.cabinGeo, bodyMat);
    cabin.position.set(0, 0.55 + 0.55 / 2 + cabinH / 2 - 0.02, -0.1);
    g.add(cabin);

    // Windshield slope — shared geo is a compromise height; tilt sells the rake.
    const ws = new THREE.Mesh(s.wsGeo, s.glassMat);
    ws.position.set(0, cabin.position.y, -0.1 + 1.05);
    ws.rotation.x = 0.25;
    g.add(ws);

    const trim = new THREE.Mesh(s.trimGeo, s.trimMat);
    trim.position.y = 0.45;
    g.add(trim);

    // Headlights — emissive box meshes only. The SpotLights that used to
    // illuminate the road were removed; setHeadlights now just tweaks the
    // shared emissive intensity on these meshes.
    const hlL = new THREE.Mesh(s.headlightGeo, s.lightMat);
    hlL.position.set(-0.55, 0.55, -2.1);
    g.add(hlL);
    const hlR = new THREE.Mesh(s.headlightGeo, s.lightMat);
    hlR.position.set(0.55, 0.55, -2.1);
    g.add(hlR);
    this.headlightMeshes = [hlL, hlR];

    const tlL = new THREE.Mesh(s.taillightGeo, s.tailMat);
    tlL.position.set(-0.5, 0.6, 2.1);
    g.add(tlL);
    const tlR = new THREE.Mesh(s.taillightGeo, s.tailMat);
    tlR.position.set(0.5, 0.6, 2.1);
    g.add(tlR);
    this.taillightMeshes = [tlL, tlR];

    // Wheels: each entry has { mesh: Group, spin: cylinder, front, side, x, z }
    // so that game.js's tire-smoke code (`w.mesh.getWorldPosition(...)`,
    // `v.wheels?.filter((w) => !w.front)`) keeps working unchanged.
    const wheelPositions = [
      { x: -0.95, z: -1.35, front: true, side: "L" },
      { x: 0.95, z: -1.35, front: true, side: "R" },
      { x: -0.95, z: 1.35, front: false, side: "L" },
      { x: 0.95, z: 1.35, front: false, side: "R" },
    ];
    this.wheels = wheelPositions.map((p) => {
      const wg = new THREE.Group();
      const w = new THREE.Mesh(s.wheelGeo, s.wheelMat);
      wg.add(w);
      const r = new THREE.Mesh(s.rimGeo, s.rimMat);
      wg.add(r);
      wg.position.set(p.x, 0.42, p.z);
      g.add(wg);
      return { mesh: wg, spin: w, ...p };
    });

    this.group = g;
  }

  // Toggling headlights mutates the shared emissive material, which means all
  // cars in the city change together. That matches a global day/night flip
  // and is intentional — see getShared() docs.
  setHeadlights(on) {
    const s = getShared();
    s.lightMat.emissiveIntensity = on ? 1.8 : 0.4;
    s.tailMat.emissiveIntensity = on ? 1.2 : 0.6;
  }

  distanceTo(pos) {
    return this.group.position.distanceTo(pos);
  }

  getExitPosition() {
    const right = new THREE.Vector3(Math.cos(this.heading), 0, -Math.sin(this.heading));
    return this.group.position.clone().add(right.multiplyScalar(1.7)).setY(0);
  }

  enter(player) {
    this.driver = player;
  }

  exit() {
    const p = this.driver;
    this.driver = null;
    return p;
  }

  resetUpright() {
    this.group.rotation.x = 0;
    this.group.rotation.z = 0;
    this.position.y = 0.5;
    this.group.position.y = 0.5;
  }

  update(dt, input, obstacles) {
    // input { throttle: -1..1, steer: -1..1, brake: 0..1, handbrake: bool, boost: bool }
    const throttle = input?.throttle ?? 0;
    const steerInput = input?.steer ?? 0;
    const brake = input?.brake ?? 0;
    const handbrake = !!input?.handbrake;
    const boost = !!input?.boost;

    const maxFwd = this.maxFwdSpeed * (boost ? 1.35 : 1);

    if (throttle > 0) {
      this.speed = clamp(this.speed + throttle * this.engineAccel * dt, -this.maxRevSpeed, maxFwd);
    } else if (throttle < 0) {
      // If currently moving forward, treat as brake first; else reverse.
      if (this.speed > 0.4) {
        this.speed = Math.max(0, this.speed - this.brakeDecel * dt);
      } else {
        this.speed = clamp(this.speed + throttle * this.engineAccel * 0.7 * dt, -this.maxRevSpeed, maxFwd);
      }
    } else {
      const sign = Math.sign(this.speed);
      this.speed -= sign * this.coastDecel * dt;
      if (Math.sign(this.speed) !== sign) this.speed = 0;
    }
    if (brake > 0) {
      const sign = Math.sign(this.speed);
      this.speed -= sign * this.brakeDecel * brake * dt;
      if (Math.sign(this.speed) !== sign) this.speed = 0;
    }
    if (handbrake) {
      const sign = Math.sign(this.speed);
      this.speed -= sign * this.brakeDecel * 0.7 * dt;
      if (Math.sign(this.speed) !== sign) this.speed = 0;
    }

    const targetSteer = steerInput * this.steerMax;
    this.steer = damp(this.steer, targetSteer, this.steerSpeed, dt);

    // Bicycle model heading change with low-speed pivot assist.
    const turnRate = (this.speed / this.wheelbase) * Math.tan(this.steer);
    const lowSpeedAssist = (1 - clamp(Math.abs(this.speed) / 6, 0, 1)) * this.steer * 0.6;
    this.heading += (turnRate + lowSpeedAssist) * dt;

    const fwd = new THREE.Vector3(-Math.sin(this.heading), 0, -Math.cos(this.heading));
    this.velocity.copy(fwd).multiplyScalar(this.speed);

    this.position.addScaledVector(this.velocity, dt);

    for (const o of obstacles) {
      const r = resolveCircleAabb(
        this.position.x,
        this.position.z,
        CAR_RADIUS,
        o.x,
        o.z,
        o.hw,
        o.hd
      );
      if (r) {
        this.position.x = r.x;
        this.position.z = r.z;
        // bleed speed proportional to collision angle (head-on bleeds more)
        const fwdDotN = fwd.x * r.nx + fwd.z * r.nz;
        const hit = clamp(-fwdDotN, 0, 1);
        this.speed *= (1 - hit * 0.6);
        this.position.x += r.nx * 0.02;
        this.position.z += r.nz * 0.02;
      }
    }

    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;

    const spin = (this.speed * dt) / 0.42;
    this.wheels.forEach((w) => {
      if (w.front) w.mesh.rotation.y = this.steer;
      w.spin.rotation.x += spin;
    });

    // Body lean/pitch on hard turns and accel (visual only).
    const lateral = Math.tan(this.steer) * this.speed * 0.02;
    this.group.rotation.z = damp(this.group.rotation.z, -lateral * 0.06, 6, dt);
    this.group.rotation.x = damp(
      this.group.rotation.x,
      (throttle - brake) * 0.015,
      6,
      dt
    );
  }
}

// --- Simple AI for ambient traffic that follows a straight road and stops at edge. ---
export class TrafficCar extends Vehicle {
  constructor(scene, opts) {
    super(scene, opts);
    // Ambient traffic doesn't cast or receive shadows — that's the bulk of the
    // savings on a 30+ car scene.
    if (this._chassisMesh) {
      this._chassisMesh.castShadow = false;
      this._chassisMesh.receiveShadow = false;
    }
    this.dirSign = opts.dirSign ?? 1; // +1 or -1
    this.axis = opts.axis ?? "x"; // moves along x or z
    this.lanePos = opts.lanePos ?? 0; // perpendicular fixed coordinate
    this.maxFwdSpeed = 14 + Math.random() * 6;
    this.cruise = 8 + Math.random() * 4;
  }

  updateAI(dt, obstacles) {
    let desiredHeading;
    if (this.axis === "x") {
      desiredHeading = this.dirSign > 0 ? -Math.PI / 2 : Math.PI / 2;
    } else {
      desiredHeading = this.dirSign > 0 ? Math.PI : 0;
    }
    this.heading = dampAngle(this.heading, desiredHeading, 6, dt);
    const fwd = new THREE.Vector3(-Math.sin(this.heading), 0, -Math.cos(this.heading));
    this.speed = damp(this.speed, this.cruise, 1.5, dt);
    this.velocity.copy(fwd).multiplyScalar(this.speed);
    this.position.addScaledVector(this.velocity, dt);

    if (this.axis === "x") this.position.z = this.lanePos;
    else this.position.x = this.lanePos;

    const limit = 1200;
    if (this.axis === "x") {
      if (this.position.x > limit) this.position.x = -limit;
      if (this.position.x < -limit) this.position.x = limit;
    } else {
      if (this.position.z > limit) this.position.z = -limit;
      if (this.position.z < -limit) this.position.z = limit;
    }

    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;
    const spin = (this.speed * dt) / 0.42;
    this.wheels.forEach((w) => {
      w.spin.rotation.x += spin;
    });
  }
}
