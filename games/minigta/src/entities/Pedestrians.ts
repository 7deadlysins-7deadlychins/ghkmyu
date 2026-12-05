import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Humanoid, randomHumanoidColors } from './Humanoid';

// Simple pedestrian NPCs. Wander randomly; flee from the player when the player
// shoots nearby. Each ped is a humanoid capsule that we move manually.

type PedState = 'wander' | 'flee' | 'dead';

export class Pedestrian {
  body: RAPIER.RigidBody;
  mesh: THREE.Group;
  humanoid: Humanoid;
  state: PedState = 'wander';
  health = 30;
  private wanderDir = new THREE.Vector3();
  private timer = 0;
  private speed = 2.2;
  private walkPhase = 0;

  constructor(physics: RAPIER.World, scene: THREE.Scene, pos: THREE.Vector3, variant: number) {
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .lockRotations()
      .setLinearDamping(0.95)
      .setGravityScale(1);
    this.body = physics.createRigidBody(desc);
    const col = RAPIER.ColliderDesc.capsule(0.5, 0.35).setFriction(0.2);
    physics.createCollider(col, this.body);

    this.mesh = new THREE.Group();
    const c = randomHumanoidColors(variant);
    this.humanoid = new Humanoid({ shirt: c.shirt, pants: c.pants, skin: 0xe8b98a });
    this.mesh.add(this.humanoid.group);
    scene.add(this.mesh);

    this.pickNewDir();
  }

  private pickNewDir() {
    const a = Math.random() * Math.PI * 2;
    this.wanderDir.set(Math.cos(a), 0, Math.sin(a));
    this.timer = 2 + Math.random() * 3;
  }

  update(dt: number, playerPos: THREE.Vector3) {
    if (this.state === 'dead') return;
    const t = this.body.translation();
    const pos = new THREE.Vector3(t.x, t.y, t.z);

    const distToPlayer = pos.distanceTo(playerPos);

    let moving = false;
    if (this.state === 'wander') {
      this.timer -= dt;
      if (this.timer <= 0) this.pickNewDir();
      const vel = this.body.linvel();
      this.body.setLinvel({ x: this.wanderDir.x * this.speed, y: vel.y, z: this.wanderDir.z * this.speed }, true);
      if (this.wanderDir.lengthSq() > 0) this.mesh.rotation.y = Math.atan2(this.wanderDir.x, this.wanderDir.z);
      moving = true;
    } else if (this.state === 'flee') {
      const away = pos.clone().sub(playerPos).setY(0).normalize();
      const vel = this.body.linvel();
      this.body.setLinvel({ x: away.x * this.speed * 2, y: vel.y, z: away.z * this.speed * 2 }, true);
      this.mesh.rotation.y = Math.atan2(away.x, away.z);
      this.timer -= dt;
      if (this.timer <= 0) this.state = 'wander';
      moving = true;
    }

    this.mesh.position.set(t.x, t.y - 0.9, t.z);
    this.humanoid.animateWalk(dt, moving ? 0.5 : 0);
  }

  scare(playerPos: THREE.Vector3) {
    if (this.state === 'dead') return;
    this.state = 'flee';
    this.timer = 4;
  }

  takeDamage(amount: number) {
    this.health -= amount;
    if (this.health <= 0) {
      this.state = 'dead';
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.mesh.rotation.z = Math.PI / 2.2; // fall over
    }
  }

  get position(): THREE.Vector3 {
    const t = this.body.translation();
    return new THREE.Vector3(t.x, t.y, t.z);
  }
}

export class PedestrianManager {
  peds: Pedestrian[] = [];

  constructor(private physics: RAPIER.World, private scene: THREE.Scene, count: number, worldSize: number) {
    for (let i = 0; i < count; i++) {
      const x = (Math.random() * 2 - 1) * (worldSize - 10);
      const z = (Math.random() * 2 - 1) * (worldSize - 10);
      this.peds.push(new Pedestrian(physics, scene, new THREE.Vector3(x, 1, z), i % 6));
    }
  }

  update(dt: number, playerPos: THREE.Vector3) {
    for (const p of this.peds) p.update(dt, playerPos);
  }

  /** Scare peds within radius of a world point (e.g. a gunshot). */
  scareNear(point: THREE.Vector3, radius: number) {
    for (const p of this.peds) {
      if (p.position.distanceTo(point) < radius) p.scare(point);
    }
  }

  /** Apply damage to the nearest ped along a ray (used by shooting). */
  damageAlongRay(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, damage: number): boolean {
    let best: Pedestrian | null = null;
    let bestT = maxDist;
    for (const p of this.peds) {
      if (p.state === 'dead') continue;
      const to = p.position.clone().sub(origin);
      const proj = to.dot(dir);
      if (proj < 0 || proj > bestT) continue;
      const perp = to.clone().sub(dir.clone().multiplyScalar(proj)).length();
      if (perp < 0.8) {
        best = p;
        bestT = proj;
      }
    }
    if (best) {
      best.takeDamage(damage);
      return true;
    }
    return false;
  }
}
