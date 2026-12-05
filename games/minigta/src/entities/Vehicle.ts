import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Materials } from '../assets/materials';
import { buildCarMesh, CAR_STYLES, CarStyleDef } from './CarFactory';
import { Humanoid } from './Humanoid';

// Arcade car: a dynamic rigid body (chassis) with 4 wheel raycasts that apply
// suspension + drive/steer forces. Tuned for fun, not realism. Visual is a
// distinct sports-car silhouette built from primitives.

export interface VehicleOptions {
  colorIndex?: number;
  isPolice?: boolean;
  styleIndex?: number;
}

export class Vehicle {
  body: RAPIER.RigidBody;
  mesh: THREE.Group;
  active = false;          // being driven by player
  health = 100;
  colorIndex: number;
  isPolice: boolean;
  style: CarStyleDef;
  driver: Humanoid | null = null;   // AI driver, ejected when player enters

  private halfExtents = { x: 0.9, y: 0.5, z: 1.9 };
  private wheelMeshes: THREE.Mesh[] = [];
  private engineForce = 55;
  private maxSteer = 0.6;
  private steer = 0;

  constructor(physics: RAPIER.World, scene: THREE.Scene, pos: THREE.Vector3, opts: VehicleOptions = {}) {
    this.colorIndex = opts.colorIndex ?? 0;
    this.isPolice = !!opts.isPolice;
    this.style = this.isPolice
      ? CAR_STYLES.find((s) => s.style === 'police')!
      : CAR_STYLES[opts.styleIndex ?? Math.floor(Math.random() * (CAR_STYLES.length - 1))];

    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y + 1, pos.z)
      .setLinearDamping(0.4)
      .setAngularDamping(0.6)
      .setCcdEnabled(true);
    this.body = physics.createRigidBody(desc);
    const col = RAPIER.ColliderDesc.cuboid(this.halfExtents.x, this.halfExtents.y, this.halfExtents.z)
      .setFriction(0.6)
      .setRestitution(0.1)
      .setDensity(1.2);
    physics.createCollider(col, this.body);

    // Visual: sports-car mesh
    this.mesh = buildCarMesh(this.style);
    scene.add(this.mesh);
  }

  /** Add an AI driver sitting in the car (used by traffic / police). */
  setDriver(scene: THREE.Scene, shirt: number, pants: number) {
    const h = new Humanoid({ shirt, pants });
    h.group.position.set(0, 0.9, this.style.cabinPos);
    this.mesh.add(h.group);
    this.driver = h;
  }

  /** Eject the current driver (e.g. when the player hijacks the car). */
  ejectDriver() {
    if (this.driver) {
      this.mesh.remove(this.driver.group);
      this.driver = null;
    }
  }

  get position(): THREE.Vector3 {
    const t = this.body.translation();
    return new THREE.Vector3(t.x, t.y, t.z);
  }

  /** Forward vector in world space (car's local -Z). */
  getForward(out: THREE.Vector3): THREE.Vector3 {
    const r = this.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    out.set(0, 0, -1).applyQuaternion(q);
    return out.normalize();
  }

  update(
    dt: number,
    input: { forward: boolean; back: boolean; left: boolean; right: boolean; brake: boolean },
    physics: RAPIER.World
  ) {
    if (!this.active) {
      // keep mesh synced even when idle
      this.syncMesh();
      return;
    }

    const t = this.body.translation();
    const r = this.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);

    // steering target
    let steerTarget = 0;
    if (input.left) steerTarget += this.maxSteer;
    if (input.right) steerTarget -= this.maxSteer;
    this.steer += (steerTarget - this.steer) * Math.min(1, dt * 8);

    // drive force
    let drive = 0;
    if (input.forward) drive = this.engineForce;
    if (input.back) drive = -this.engineForce * 0.6;
    if (input.brake) drive = 0;

    // apply engine force along forward, at the wheels (rear-wheel drive feel)
    const vel = this.body.linvel();
    const speed = Math.hypot(vel.x, vel.z);

    if (drive !== 0) {
      this.body.applyImpulse(
        { x: fwd.x * drive * dt, y: 0, z: fwd.z * drive * dt },
        true
      );
    }

    // steering: yaw torque proportional to speed
    if (speed > 0.5) {
      const yawTorque = -this.steer * speed * 0.04 * dt;
      this.body.applyTorqueImpulse({ x: 0, y: yawTorque, z: 0 }, true);
    }

    // clamp top speed
    const maxSpeed = 38;
    if (speed > maxSpeed) {
      const scale = maxSpeed / speed;
      this.body.setLinvel({ x: vel.x * scale, y: vel.y, z: vel.z * scale }, true);
    }

    // keep upright (auto-recover if flipped)
    if (up.y < 0.2) {
      this.body.applyTorqueImpulse({ x: 0, y: 2 * dt, z: 0 }, true);
    }

    this.syncMesh();
  }

  private syncMesh() {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    // spin wheels visually based on speed
    const vel = this.body.linvel();
    const spin = (vel.z) * 0.05;
    for (const w of this.wheelMeshes) w.rotation.x += spin;
  }

  takeDamage(amount: number) {
    this.health -= amount;
    if (this.health < 0) this.health = 0;
  }
}
