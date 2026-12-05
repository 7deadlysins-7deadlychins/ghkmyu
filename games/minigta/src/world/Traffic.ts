import * as THREE from 'three';
import { Vehicle } from '../entities/Vehicle';
import { World } from './World';

// Ambient traffic: spawns a handful of AI cars that drive along the road grid
// between random intersections, then despawns when far from the player.

export class Traffic {
  cars: Vehicle[] = [];
  private intersections: { x: number; z: number }[];

  constructor(
    private physics: any,
    private scene: THREE.Scene,
    world: World,
    private player: { position: THREE.Vector3 },
    count = 8
  ) {
    this.intersections = world.intersections;
    for (let i = 0; i < count; i++) this.spawnCar();
  }

  private spawnCar() {
    const node = this.intersections[Math.floor(Math.random() * this.intersections.length)];
    const car = new Vehicle(this.physics, this.scene, new THREE.Vector3(node.x, 1, node.z), {
      styleIndex: Math.floor(Math.random() * 4)
    });
    car.setDriver(this.scene, 0x2b6cb0, 0x1a202c);
    (car as any)._target = this.randomNode();
    (car as any)._speed = 8 + Math.random() * 6;
    this.cars.push(car);
  }

  private randomNode() {
    return this.intersections[Math.floor(Math.random() * this.intersections.length)];
  }

  update(dt: number) {
    const pp = this.player.position;
    for (const car of this.cars) {
      // player is driving this car — let the main loop handle input
      if (car.active) {
        car.update(dt, { forward: false, back: false, left: false, right: false, brake: false }, this.physics);
        continue;
      }
      const t = car.body.translation();
      const pos = new THREE.Vector3(t.x, t.y, t.z);
      const target = (car as any)._target as { x: number; z: number };

      const toTarget = new THREE.Vector3(target.x - pos.x, 0, target.z - pos.z);
      const dist = toTarget.length();
      if (dist < 4) {
        (car as any)._target = this.randomNode();
      } else {
        toTarget.normalize();
        // steer car toward target by setting velocity
        const speed = (car as any)._speed as number;
        car.body.setLinvel({ x: toTarget.x * speed, y: car.body.linvel().y, z: toTarget.z * speed }, true);
        // face direction
        const yaw = Math.atan2(toTarget.x, toTarget.z);
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
        car.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      }

      // despawn + respawn if far from player to keep things fresh
      if (pos.distanceTo(pp) > 220) {
        car.body.setTranslation({ x: this.randomNode().x, y: 1, z: this.randomNode().z }, true);
      }

      car.update(dt, { forward: false, back: false, left: false, right: false, brake: false }, this.physics);
    }
  }
}
