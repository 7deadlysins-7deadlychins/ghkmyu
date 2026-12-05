import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { FollowCamera } from '../systems/Camera';
import { Humanoid } from './Humanoid';

// Third-person character controller. A capsule rigid body moved by setting
// linear velocity from input; faces the camera yaw. Handles jump + enter/exit.
// Visual is a humanoid built from primitives with a walk-cycle animation.

export class Player {
  body: RAPIER.RigidBody;
  mesh: THREE.Group;
  humanoid: Humanoid;
  health = 100;
  armor = 0;
  alive = true;
  inVehicle = false;

  private radius = 0.4;
  private height = 1.6;
  private speed = 7;
  private grounded = false;
  private tmp = new THREE.Vector3();
  private moveSpeed01 = 0;

  constructor(physics: RAPIER.World, scene: THREE.Scene, spawn: THREE.Vector3) {
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .lockRotations()
      .setLinearDamping(0.9)
      .setCcdEnabled(true);
    this.body = physics.createRigidBody(desc);
    const col = RAPIER.ColliderDesc.capsule(this.height / 2 - this.radius, this.radius)
      .setFriction(0.1)
      .setRestitution(0);
    physics.createCollider(col, this.body);

    // Visual: humanoid
    this.mesh = new THREE.Group();
    this.humanoid = new Humanoid({ skin: 0xf0c090, shirt: 0x2b6cb0, pants: 0x1a202c, hair: 0x2a1a0a });
    this.mesh.add(this.humanoid.group);
    scene.add(this.mesh);
  }

  get position(): THREE.Vector3 {
    const t = this.body.translation();
    return new THREE.Vector3(t.x, t.y, t.z);
  }

  /** Returns true if currently on the ground (short raycast down). */
  private checkGrounded(physics: RAPIER.World): boolean {
    const t = this.body.translation();
    const ray = new RAPIER.Ray({ x: t.x, y: t.y, z: t.z }, { x: 0, y: -1, z: 0 });
    const hit = physics.castRay(ray, this.height / 2 + 0.15, true, undefined, undefined, undefined, this.body);
    return !!hit;
  }

  update(
    dt: number,
    input: { forward: boolean; back: boolean; left: boolean; right: boolean; sprint: boolean; jump: boolean },
    cam: FollowCamera,
    physics: RAPIER.World
  ) {
    if (!this.alive || this.inVehicle) {
      this.humanoid.animateWalk(dt, 0);
      return;
    }

    this.grounded = this.checkGrounded(physics);

    const fwd = cam.getForward(this.tmp).clone();
    const right = cam.getRight(new THREE.Vector3()).clone();

    const move = new THREE.Vector3();
    if (input.forward) move.add(fwd);
    if (input.back) move.sub(fwd);
    if (input.right) move.add(right);
    if (input.left) move.sub(right);

    const sp = input.sprint ? this.speed * 1.6 : this.speed;
    let moving = false;
    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(sp);
      moving = true;
      // face movement direction
      const yaw = Math.atan2(move.x, move.z);
      this.mesh.rotation.y = yaw;
    }

    const vel = this.body.linvel();
    this.body.setLinvel({ x: move.x, y: vel.y, z: move.z }, true);

    if (input.jump && this.grounded) {
      this.body.setLinvel({ x: vel.x, y: 6.5, z: vel.z }, true);
    }

    // sync mesh
    const t = this.body.translation();
    this.mesh.position.set(t.x, t.y - this.height / 2, t.z);

    // walk animation
    this.moveSpeed01 += ((moving ? (input.sprint ? 1 : 0.55) : 0) - this.moveSpeed01) * Math.min(1, dt * 10);
    this.humanoid.animateWalk(dt, this.moveSpeed01);
  }

  takeDamage(amount: number) {
    if (!this.alive) return;
    if (this.armor > 0) {
      const absorbed = Math.min(this.armor, amount * 0.6);
      this.armor -= absorbed;
      amount -= absorbed;
    }
    this.health -= amount;
    if (this.health <= 0) {
      this.health = 0;
      this.alive = false;
    }
  }

  respawn(pos: THREE.Vector3) {
    this.body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.health = 50;
    this.armor = 0;
    this.alive = true;
    this.inVehicle = false;
  }

  /** Disable the player's physics body while driving so it doesn't fight the car. */
  setDriving(active: boolean) {
    if (active) {
      this.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    } else {
      this.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    }
  }
}
