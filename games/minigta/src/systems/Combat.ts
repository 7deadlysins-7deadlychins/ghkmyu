import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Player } from '../entities/Player';
import { PedestrianManager } from '../entities/Pedestrians';
import { WeaponSystem } from '../entities/Weapon';
import { Vehicle } from '../entities/Vehicle';

// Resolves shooting: casts a ray from the camera, applies damage to the first
// entity hit (ped, vehicle, or player-via-police handled elsewhere), and raises
// the wanted level through a callback.

export class Combat {
  onCrime: (severity: number) => void = () => {};

  constructor(
    private physics: RAPIER.World,
    private player: Player,
    private peds: PedestrianManager,
    private weapon: WeaponSystem,
    private vehicles: Vehicle[],
    private getCameraAim: () => { origin: THREE.Vector3; dir: THREE.Vector3 }
  ) {}

  /** Fire the current weapon. `held` = fire input down this frame, `edge` =
   *  pressed this frame. Auto weapons use held; semi-auto use edge. */
  fire(dt: number, held: boolean, edge: boolean): boolean {
    const { origin, dir } = this.getCameraAim();
    const trigger = this.weapon.current.auto ? held : edge;
    const shot = this.weapon.tryFire(origin, dir, this.physics, dt, trigger);
    if (!shot) return false;

    // Determine what we hit by checking peds + vehicles along the ray.
    let committedCrime = false;

    // Peds
    if (this.peds.damageAlongRay(origin, dir, this.weapon.current.range, this.weapon.current.damage)) {
      committedCrime = true;
    }

    // Vehicles (parked + traffic + police)
    let bestV: Vehicle | null = null;
    let bestT = this.weapon.current.range;
    for (const v of this.allVehicles()) {
      const to = v.position.clone().sub(origin);
      const proj = to.dot(dir);
      if (proj < 0 || proj > bestT) continue;
      const perp = to.clone().sub(dir.clone().multiplyScalar(proj)).length();
      if (perp < 2.2) { bestV = v; bestT = proj; }
    }
    if (bestV) {
      bestV.takeDamage(this.weapon.current.damage);
      committedCrime = true;
    }

    if (committedCrime) this.onCrime(1);
    return true;
  }

  /** Drive-by: shoot from inside a vehicle toward camera aim. */
  fireFromVehicle(dt: number, held: boolean, edge: boolean): boolean {
    const { origin, dir } = this.getCameraAim();
    const trigger = this.weapon.current.auto ? held : edge;
    const shot = this.weapon.tryFire(origin, dir, this.physics, dt, trigger);
    if (!shot) return false;
    if (this.peds.damageAlongRay(origin, dir, this.weapon.current.range, this.weapon.current.damage)) {
      this.onCrime(1);
    }
    return true;
  }

  private allVehicles(): Vehicle[] {
    return [...this.vehicles, ...this.policeCars()];
  }

  private policeCars(): Vehicle[] {
    // PoliceManager exposes its cars array; we reach it lazily to avoid a hard
    // import cycle. The Game passes it in via setPolice.
    return this._policeCars;
  }

  private _policeCars: Vehicle[] = [];
  setPolice(cars: Vehicle[]) { this._policeCars = cars; }
}
