/**
 * motorcycle.js - Drivable motorcycle.
 *
 * A two-wheeled vehicle that mirrors Vehicle's public API (update/enter/exit/
 * etc.) but is quicker and leans aggressively into turns with wheelie/stoppie
 * pitch. Builds a rider that toggles on mount and shares one pool of
 * pre-rotated geometries and materials across every bike.
 */
import * as THREE from "three";
import { clamp, damp, pick, resolveCircleAabb } from "./utils.js";
import { CAR_COLORS } from "./vehicle.js";

// Smaller than the car's CAR_RADIUS (2.2) so bikes can thread between obstacles.
const BIKE_RADIUS = 0.9;

// ---------------------------------------------------------------------------
// Shared GPU resources for every Motorcycle instance (same pattern as
// vehicle.js — see getShared() docs there for the why).
//
// All geos are baked with their per-mesh rotations (capsule lying along Z,
// exhaust pipes along Z, headlight disc face-on) so that meshes don't need a
// per-instance rotation set at build time. Segment counts on cylinders are
// halved from the original; the bike silhouette stays identical at gameplay
// distance.
// ---------------------------------------------------------------------------
let _motoShared = null;
function getMotoShared() {
  if (_motoShared) return _motoShared;

  const frontR = 0.34;
  const rearR = 0.38;

  const frontWheelGeo = new THREE.CylinderGeometry(frontR, frontR, 0.14, 12);
  frontWheelGeo.rotateZ(Math.PI / 2);
  const frontRimGeo = new THREE.CylinderGeometry(frontR * 0.55, frontR * 0.55, 0.16, 8);
  frontRimGeo.rotateZ(Math.PI / 2);
  const rearWheelGeo = new THREE.CylinderGeometry(rearR, rearR, 0.2, 12);
  rearWheelGeo.rotateZ(Math.PI / 2);
  const rearRimGeo = new THREE.CylinderGeometry(rearR * 0.55, rearR * 0.55, 0.22, 8);
  rearRimGeo.rotateZ(Math.PI / 2);

  // Pre-rotated so we don't pay a per-instance Euler set on these meshes.
  const tankGeo = new THREE.CapsuleGeometry(0.22, 0.5, 4, 8);
  tankGeo.rotateX(Math.PI / 2);
  const pipeGeo = new THREE.CylinderGeometry(0.06, 0.05, 1.0, 6);
  pipeGeo.rotateX(Math.PI / 2);
  const headlightGeo = new THREE.CylinderGeometry(0.13, 0.13, 0.09, 10);
  headlightGeo.rotateX(Math.PI / 2);

  _motoShared = {
    frameGeo: new THREE.BoxGeometry(0.18, 0.16, 1.3),
    engineGeo: new THREE.BoxGeometry(0.46, 0.28, 0.55),
    tankGeo,
    panelGeo: new THREE.BoxGeometry(0.04, 0.3, 0.7),
    seatGeo: new THREE.BoxGeometry(0.32, 0.1, 0.55),
    rearFairingGeo: new THREE.BoxGeometry(0.3, 0.2, 0.4),
    pipeGeo,
    taillightGeo: new THREE.BoxGeometry(0.24, 0.08, 0.04),
    forkGeo: new THREE.CylinderGeometry(0.04, 0.04, 0.75, 6),
    stemGeo: new THREE.BoxGeometry(0.08, 0.22, 0.08),
    barsGeo: new THREE.BoxGeometry(0.72, 0.05, 0.06),
    headlightGeo,
    frontWheelGeo,
    frontRimGeo,
    rearWheelGeo,
    rearRimGeo,
    // Rider — built once per bike but every rider shares these.
    riderTorsoGeo: new THREE.CapsuleGeometry(0.22, 0.5, 4, 8),
    riderHeadGeo: new THREE.SphereGeometry(0.19, 10, 8),
    riderVisorGeo: new THREE.BoxGeometry(0.3, 0.06, 0.04),
    riderArmGeo: new THREE.CylinderGeometry(0.07, 0.06, 0.65, 6),
    // Lambert everywhere except body paint + emissives.
    darkMat: new THREE.MeshLambertMaterial({ color: 0x111111 }),
    chromeMat: new THREE.MeshLambertMaterial({ color: 0xbfbfd1 }),
    tireMat: new THREE.MeshLambertMaterial({ color: 0x111111 }),
    rimMat: new THREE.MeshLambertMaterial({ color: 0xbfbfd1 }),
    headlightMat: new THREE.MeshStandardMaterial({
      color: 0xfff2c2,
      emissive: 0xfff2c2,
      emissiveIntensity: 0.9,
    }),
    tailMat: new THREE.MeshStandardMaterial({
      color: 0xff2f2f,
      emissive: 0xff2f2f,
      emissiveIntensity: 0.8,
    }),
    riderJacketMat: new THREE.MeshLambertMaterial({ color: 0x14141c }),
    riderHelmetMat: new THREE.MeshLambertMaterial({ color: 0x101012 }),
    riderVisorMat: new THREE.MeshLambertMaterial({
      color: 0x0a1a2a,
      transparent: true,
      opacity: 0.7,
    }),
    bodyMats: new Map(), // color -> shared MeshStandardMaterial
  };
  return _motoShared;
}

function getMotoBodyMat(color) {
  const s = getMotoShared();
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

// A drivable motorbike that mirrors the public API of `Vehicle`
// (constructor signature, update/enter/exit/distanceTo/getExitPosition/
// resetUpright/setHeadlights, plus .group/.position/.velocity/.heading/
// .speed/.steer/.wheels/.driver/.maxFwdSpeed).
//
// Visual differences vs a car: narrower silhouette, two wheels, capsule
// fuel tank, handlebars, single round headlight, twin chrome exhausts and
// an aggressive lean into turns plus pitch on accel/brake.
export class Motorcycle {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.color = opts.color ?? pick(CAR_COLORS);
    this.position = new THREE.Vector3(opts.x ?? 0, 0.5, opts.z ?? 0);
    this.velocity = new THREE.Vector3();
    this.heading = opts.heading ?? 0; // yaw radians; 0 = facing -Z (matches Vehicle)
    this.speed = 0; // forward-signed scalar speed (m/s)
    this.steer = 0; // current steer angle radians (-MAX..MAX)

    // Tuning — quicker, leaner, sharper than the car.
    this.maxFwdSpeed = 42;
    this.maxRevSpeed = 8;
    this.engineAccel = 22;
    this.brakeDecel = 32;
    this.coastDecel = 5;
    this.steerMax = 0.7;
    this.steerSpeed = 6.0;
    this.wheelbase = 1.7;

    this.driver = null;
    this.kind = opts.kind ?? "motorcycle";

    this._build();
    scene.add(this.group);
  }

  _build() {
    const s = getMotoShared();
    const bodyMat = getMotoBodyMat(this.color);

    const g = new THREE.Group();
    g.position.copy(this.position);
    g.rotation.y = this.heading;

    const frontR = 0.34;
    const rearR = 0.38;
    const halfWB = this.wheelbase / 2;

    // Frame backbone is the only shadow caster on the bike — keeps a faint
    // ground shadow visible without paying for N×many per-bike shadow casts.
    const frame = new THREE.Mesh(s.frameGeo, s.darkMat);
    frame.position.set(0, 0.55, 0);
    frame.castShadow = true;
    g.add(frame);

    const engine = new THREE.Mesh(s.engineGeo, s.darkMat);
    engine.position.set(0, 0.38, -0.05);
    g.add(engine);

    // Fuel tank — geo is pre-rotated to lie along Z (see getMotoShared).
    const tank = new THREE.Mesh(s.tankGeo, bodyMat);
    tank.position.set(0, 0.78, -0.05);
    g.add(tank);

    for (const side of [-1, 1]) {
      const panel = new THREE.Mesh(s.panelGeo, bodyMat);
      panel.position.set(side * 0.22, 0.55, -0.1);
      g.add(panel);
    }

    const seat = new THREE.Mesh(s.seatGeo, s.darkMat);
    seat.position.set(0, 0.82, 0.45);
    g.add(seat);

    const rearFairing = new THREE.Mesh(s.rearFairingGeo, bodyMat);
    rearFairing.position.set(0, 0.86, 0.78);
    g.add(rearFairing);

    // Twin chrome exhaust pipes — geo is pre-rotated to lie along Z.
    for (const side of [-1, 1]) {
      const pipe = new THREE.Mesh(s.pipeGeo, s.chromeMat);
      pipe.position.set(side * 0.28, 0.42, 0.35);
      g.add(pipe);
    }

    const taillight = new THREE.Mesh(s.taillightGeo, s.tailMat);
    taillight.position.set(0, 0.92, 1.0);
    g.add(taillight);
    this.taillightMeshes = [taillight];

    // ===== Front (steerable) wheel assembly =====
    // Everything in this group yaws with `this.steer`: wheel, forks,
    // handlebars and the round headlight.
    const frontGroup = new THREE.Group();
    frontGroup.position.set(0, frontR, -halfWB);
    g.add(frontGroup);

    const frontWheel = new THREE.Mesh(s.frontWheelGeo, s.tireMat);
    frontGroup.add(frontWheel);

    const frontRim = new THREE.Mesh(s.frontRimGeo, s.rimMat);
    frontGroup.add(frontRim);

    for (const side of [-1, 1]) {
      const fork = new THREE.Mesh(s.forkGeo, s.chromeMat);
      fork.position.set(side * 0.08, 0.3, 0.04);
      fork.rotation.x = 0.18; // slight rake (per-instance, geo stays upright)
      frontGroup.add(fork);
    }

    const stem = new THREE.Mesh(s.stemGeo, s.darkMat);
    stem.position.set(0, 0.55, 0.05);
    frontGroup.add(stem);

    const bars = new THREE.Mesh(s.barsGeo, s.darkMat);
    bars.position.set(0, 0.66, 0.05);
    frontGroup.add(bars);

    // Round headlight — geo is pre-rotated face-on. The SpotLight that used to
    // throw a cone of light onto the road was removed; setHeadlights now just
    // tweaks the shared emissive intensity on this mesh.
    const headlight = new THREE.Mesh(s.headlightGeo, s.headlightMat);
    headlight.position.set(0, 0.28, -0.06);
    frontGroup.add(headlight);
    this.headlightMeshes = [headlight];

    // ===== Rear (non-steering) wheel assembly =====
    const rearGroup = new THREE.Group();
    rearGroup.position.set(0, rearR, halfWB);
    g.add(rearGroup);

    const rearWheel = new THREE.Mesh(s.rearWheelGeo, s.tireMat);
    rearGroup.add(rearWheel);

    const rearRim = new THREE.Mesh(s.rearRimGeo, s.rimMat);
    rearGroup.add(rearRim);

    // Same shape Vehicle exposes: { mesh, spin, front, side, x, z }.
    // Front entry comes first so external callers can rely on indexing.
    this.wheels = [
      { mesh: frontGroup, spin: frontWheel, front: true, side: "C", x: 0, z: -halfWB },
      { mesh: rearGroup, spin: rearWheel, front: false, side: "C", x: 0, z: halfWB },
    ];

    // Rider — built once and toggled visible on enter/exit.
    this.rider = this._buildRider();
    this.rider.visible = false;
    g.add(this.rider);

    this.group = g;
  }

  _buildRider() {
    const s = getMotoShared();
    const r = new THREE.Group();

    const torso = new THREE.Mesh(s.riderTorsoGeo, s.riderJacketMat);
    torso.position.set(0, 1.18, 0.2);
    torso.rotation.x = -0.32;
    r.add(torso);

    const head = new THREE.Mesh(s.riderHeadGeo, s.riderHelmetMat);
    head.position.set(0, 1.55, -0.05);
    r.add(head);

    const visor = new THREE.Mesh(s.riderVisorGeo, s.riderVisorMat);
    visor.position.set(0, 1.57, -0.22);
    r.add(visor);

    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(s.riderArmGeo, s.riderJacketMat);
      arm.position.set(side * 0.2, 1.05, -0.15);
      arm.rotation.x = -1.05;
      r.add(arm);
    }

    return r;
  }

  // Mutates the shared emissive material — affects every bike in the city,
  // which is what we want for a global day/night flip. See getMotoShared docs.
  setHeadlights(on) {
    const s = getMotoShared();
    s.headlightMat.emissiveIntensity = on ? 1.8 : 0.4;
    s.tailMat.emissiveIntensity = on ? 1.2 : 0.6;
  }

  distanceTo(pos) {
    return this.group.position.distanceTo(pos);
  }

  // Slightly tighter than the car so the rider doesn't pop out into traffic.
  getExitPosition() {
    const right = new THREE.Vector3(Math.cos(this.heading), 0, -Math.sin(this.heading));
    return this.group.position.clone().add(right.multiplyScalar(1.2)).setY(0);
  }

  enter(player) {
    this.driver = player;
    if (this.rider) this.rider.visible = true;
  }

  exit() {
    const p = this.driver;
    this.driver = null;
    if (this.rider) this.rider.visible = false;
    return p;
  }

  resetUpright() {
    this.group.rotation.x = 0;
    this.group.rotation.z = 0;
    this.position.y = 0.5;
    this.group.position.y = 0.5;
  }

  update(dt, input, obstacles) {
    // input { throttle: -1..1, steer: -1..1, brake: 0..1, handbrake, boost }
    const throttle = input?.throttle ?? 0;
    const steerInput = input?.steer ?? 0;
    const brake = input?.brake ?? 0;
    const handbrake = !!input?.handbrake;
    const boost = !!input?.boost;

    const maxFwd = this.maxFwdSpeed * (boost ? 1.35 : 1);

    // Speed integration — same throttle/brake/coast/handbrake model as Vehicle.
    if (throttle > 0) {
      this.speed = clamp(
        this.speed + throttle * this.engineAccel * dt,
        -this.maxRevSpeed,
        maxFwd
      );
    } else if (throttle < 0) {
      if (this.speed > 0.4) {
        this.speed = Math.max(0, this.speed - this.brakeDecel * dt);
      } else {
        this.speed = clamp(
          this.speed + throttle * this.engineAccel * 0.7 * dt,
          -this.maxRevSpeed,
          maxFwd
        );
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

    // Bicycle model heading change, with a touch of in-place pivot at low speed.
    const turnRate = (this.speed / this.wheelbase) * Math.tan(this.steer);
    const lowSpeedAssist =
      (1 - clamp(Math.abs(this.speed) / 6, 0, 1)) * this.steer * 0.5;
    this.heading += (turnRate + lowSpeedAssist) * dt;

    const fwd = new THREE.Vector3(-Math.sin(this.heading), 0, -Math.cos(this.heading));
    this.velocity.copy(fwd).multiplyScalar(this.speed);

    this.position.addScaledVector(this.velocity, dt);

    // Collide vs buildings using the same circle-vs-AABB resolver as Vehicle,
    // just with a smaller radius and a slightly higher head-on speed bleed.
    for (const o of obstacles) {
      const r = resolveCircleAabb(
        this.position.x,
        this.position.z,
        BIKE_RADIUS,
        o.x,
        o.z,
        o.hw,
        o.hd
      );
      if (r) {
        this.position.x = r.x;
        this.position.z = r.z;
        const fwdDotN = fwd.x * r.nx + fwd.z * r.nz;
        const hit = clamp(-fwdDotN, 0, 1);
        this.speed *= 1 - hit * 0.7;
        this.position.x += r.nx * 0.02;
        this.position.z += r.nz * 0.02;
      }
    }

    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;

    // Wheel visuals: front yaws with steer, both spin like Vehicle's wheels.
    const spin = (this.speed * dt) / 0.36;
    this.wheels.forEach((w) => {
      if (w.front) w.mesh.rotation.y = this.steer;
      w.spin.rotation.x += spin;
    });

    // Aggressive lean INTO the turn (opposite sign to the car's body roll).
    // At max steer (0.7) and max speed (42): tan(0.7)*42 ≈ 35.3, *0.012 ≈ 0.42 rad,
    // clamped to 0.4 so the bike doesn't slam into the ground visually.
    const lateral = Math.tan(this.steer) * this.speed;
    const targetLean = clamp(lateral * 0.012, -0.4, 0.4);
    this.group.rotation.z = damp(this.group.rotation.z, targetLean, 6, dt);

    // Pitch: wheelie under hard accel, stoppie under hard brake (±0.09 rad).
    const accelInput = throttle - brake;
    const targetPitch = clamp(accelInput * 0.09, -0.1, 0.1);
    this.group.rotation.x = damp(this.group.rotation.x, targetPitch, 6, dt);
  }
}
