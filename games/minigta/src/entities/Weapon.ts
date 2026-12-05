import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Materials } from '../assets/materials';

// Weapon definitions + a hitscan shooter. Bullets are visual tracers only;
// damage is applied via Rapier raycast against entity colliders.

export interface WeaponDef {
  name: string;
  damage: number;
  magSize: number;
  fireRate: number;     // seconds between shots
  range: number;
  auto: boolean;        // hold to fire
  reloadTime: number;
}

export const WEAPONS: WeaponDef[] = [
  { name: 'Fist', damage: 8, magSize: Infinity, fireRate: 0.4, range: 2.2, auto: false, reloadTime: 0 },
  { name: 'Pistol', damage: 22, magSize: 12, fireRate: 0.22, range: 80, auto: false, reloadTime: 1.0 },
  { name: 'SMG', damage: 14, magSize: 30, fireRate: 0.08, range: 70, auto: true, reloadTime: 1.4 },
  { name: 'Rifle', damage: 45, magSize: 8, fireRate: 0.5, range: 160, auto: false, reloadTime: 1.6 }
];

export class WeaponSystem {
  index = 1;
  ammo: number[] = [];
  reloading = false;
  private reloadTimer = 0;
  private cooldown = 0;
  private tracerGroup = new THREE.Group();

  constructor(scene: THREE.Scene) {
    this.ammo = WEAPONS.map((w) => w.magSize);
    scene.add(this.tracerGroup);
  }

  get current(): WeaponDef { return WEAPONS[this.index]; }

  select(i: number) {
    if (i >= 0 && i < WEAPONS.length && i !== this.index) {
      this.index = i;
      this.reloading = false;
      this.reloadTimer = 0;
    }
  }

  reload() {
    const w = this.current;
    if (this.reloading || this.ammo[this.index] >= w.magSize) return;
    this.reloading = true;
    this.reloadTimer = w.reloadTime;
  }

  /** Try to fire. `trigger` is true while the fire input is held. For semi-auto
   *  weapons the caller should only pass true on the press edge. Returns shot
   *  info if a shot happened this frame. */
  tryFire(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    physics: RAPIER.World,
    dt: number,
    trigger: boolean
  ): { hitPoint: THREE.Vector3 | null; endPoint: THREE.Vector3 } | null {
    this.cooldown -= dt;
    if (this.reloading) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) {
        this.ammo[this.index] = this.current.magSize;
        this.reloading = false;
      }
      return null;
    }

    const w = this.current;
    // Semi-auto: require a fresh trigger press; auto: require held + cooldown.
    const wantsToFire = w.auto ? trigger : trigger && this.cooldown <= 0;
    if (!wantsToFire) return null;
    if (this.ammo[this.index] <= 0) {
      this.reload();
      return null;
    }

    this.cooldown = w.fireRate;
    this.ammo[this.index] -= 1;
    if (this.ammo[this.index] <= 0) this.reload();

    const ray = new RAPIER.Ray(
      { x: origin.x, y: origin.y, z: origin.z },
      { x: dir.x, y: dir.y, z: dir.z }
    );
    const maxToi = w.range;
    const hit = physics.castRayAndGetNormal(ray, maxToi, true);
    const end = origin.clone().add(dir.clone().multiplyScalar(hit ? hit.timeOfImpact : maxToi));

    this.spawnTracer(origin, end);
    return { hitPoint: hit ? end : null, endPoint: end };
  }

  private spawnTracer(a: THREE.Vector3, b: THREE.Vector3) {
    const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xfff1a8 }));
    this.tracerGroup.add(line);
    setTimeout(() => {
      this.tracerGroup.remove(line);
      geo.dispose();
    }, 60);
  }

  reset() {
    this.ammo = WEAPONS.map((w) => w.magSize);
    this.reloading = false;
    this.index = 1;
  }
}
