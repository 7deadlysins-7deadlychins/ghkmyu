import * as THREE from 'three';
import { Vehicle } from './Vehicle';

// Police car AI. When the wanted level is active, police cars spawn and chase
// the player, ramming toward the player's position. They despawn when the
// wanted level drops to zero.

export class PoliceManager {
  cars: Vehicle[] = [];
  private spawnTimer = 0;

  constructor(
    private physics: any,
    private scene: THREE.Scene,
    private player: { position: THREE.Vector3; takeDamage: (n: number) => void },
    private getWanted: () => number
  ) {}

  private spawnNear(pos: THREE.Vector3) {
    const angle = Math.random() * Math.PI * 2;
    const r = 40 + Math.random() * 30;
    const spawn = new THREE.Vector3(pos.x + Math.cos(angle) * r, 1, pos.z + Math.sin(angle) * r);
    const car = new Vehicle(this.physics, this.scene, spawn, { isPolice: true });
    car.setDriver(this.scene, 0x1e3a8a, 0x111827);
    this.cars.push(car);
  }

  update(dt: number, playerPos: THREE.Vector3) {
    const wanted = this.getWanted();

    // spawn logic based on wanted level
    if (wanted > 0) {
      this.spawnTimer -= dt;
      const desired = Math.min(wanted, 5); // up to 5 cars
      if (this.cars.length < desired && this.spawnTimer <= 0) {
        this.spawnNear(playerPos);
        this.spawnTimer = 3;
      }
    } else {
      // despawn all when no wanted
      for (const c of this.cars) {
        // remove from scene + physics
        this.scene.remove(c.mesh);
        this.physics.removeRigidBody(c.body);
      }
      this.cars = [];
    }

    // chase behaviour
    for (const car of this.cars) {
      // player hijacked this cruiser — don't fight for control
      if (car.active) {
        car.update(dt, { forward: false, back: false, left: false, right: false, brake: false }, this.physics);
        continue;
      }
      const t = car.body.translation();
      const pos = new THREE.Vector3(t.x, t.y, t.z);
      const toPlayer = playerPos.clone().sub(pos).setY(0);
      const dist = toPlayer.length();
      if (dist > 1) {
        toPlayer.normalize();
        const speed = 16 + wanted * 2;
        car.body.setLinvel({ x: toPlayer.x * speed, y: car.body.linvel().y, z: toPlayer.z * speed }, true);
        const yaw = Math.atan2(toPlayer.x, toPlayer.z);
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
        car.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      }
      // ram damage when close
      if (dist < 3.5) this.player.takeDamage(8 * dt);

      car.update(dt, { forward: false, back: false, left: false, right: false, brake: false }, this.physics);
    }
  }
}
