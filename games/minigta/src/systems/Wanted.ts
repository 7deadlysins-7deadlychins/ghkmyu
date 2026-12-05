import * as THREE from 'three';

// Wanted / police response system. Stars 0-5. Crimes raise stars; staying
// outside the search radius (and hidden) for a cooldown decays them.

export class Wanted {
  level = 0;
  private cooldown = 0;
  private searchRadius = 60;
  private hiddenTimer = 0;

  constructor(private playerPos: () => THREE.Vector3) {}

  commitCrime(severity = 1) {
    this.level = Math.min(5, this.level + severity);
    this.cooldown = 0;
    this.hiddenTimer = 0;
  }

  /** Call each frame. If the player is far from where crimes happened and
   *  stays hidden, stars decay over time. */
  update(dt: number, lastCrimePos: THREE.Vector3 | null) {
    if (this.level <= 0) return;

    const pos = this.playerPos();
    const farFromCrime = !lastCrimePos || pos.distanceTo(lastCrimePos) > this.searchRadius;

    if (farFromCrime) {
      this.hiddenTimer += dt;
      // decay: 1 star every ~6 seconds hidden
      if (this.hiddenTimer > 6) {
        this.level -= 1;
        this.hiddenTimer = 0;
        if (this.level < 0) this.level = 0;
      }
    } else {
      this.hiddenTimer = 0;
    }
  }

  reset() {
    this.level = 0;
    this.hiddenTimer = 0;
  }
}
