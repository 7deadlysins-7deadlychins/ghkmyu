// Shared behaviour for anyone who shoots back: burst fire, accuracy model,
// cover seeking and last-known-position memory.
import * as THREE from 'three';
import { Character, STATE } from './Character.js';
import { clamp, rand, randInt, chance, damp, TAU } from '../core/Utils.js';

export class Combatant extends Character {
  constructor(game, kind) {
    super(game, kind);
    this.hasGun = true;

    // gun profile
    this.gun = {
      damage: 8, rpm: 380, accuracy: 0.5, range: 60, sound: 'pistol',
      burstMin: 3, burstMax: 5, pauseMin: 1.3, pauseMax: 2.6,
    };
    this.burstLeft = 0;
    this.nextShotAt = 0;
    this.nextBurstAt = 0;
    this.aimPitch = 0;
    this.strafeDir = chance(0.5) ? 1 : -1;
    this.strafeTimer = 0;
    this.repositionTimer = rand(2, 5);
    this.coverPoint = null;
    this.seesTarget = false;
    this.seeTimer = 0;
    this.loseTimer = 0;

    this._from = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._aim = new THREE.Vector3();
  }

  /** Muzzle position: roughly where the NPC's gun sits. */
  gunPosition(out = this._from) {
    const f = this.forward;
    return out.set(
      this.position.x + f.x * 0.45 + -f.z * 0.18,
      this.position.y + 1.42 * this.scale,
      this.position.z + f.z * 0.45 + f.x * 0.18
    );
  }

  /** Probability that a shot at the player connects. */
  computeAccuracy(dist) {
    const p = this.game.player;
    let acc = this.gun.accuracy;
    acc *= clamp(1 - (dist - 7) / 55, 0.18, 1);
    if (p.speed2D > 4.5) acc *= 0.62;
    else if (p.speed2D > 1.5) acc *= 0.82;
    if (p.crouching) acc *= 0.85;
    if (p.inVehicle) acc *= 0.7;
    acc *= this.game.difficulty ?? 1;
    return clamp(acc, 0.05, 0.85);
  }

  /** Fire at the player if the timers allow. Returns true if a shot went off. */
  updateShooting(dt, targetPos) {
    const now = this.game.elapsed;
    const game = this.game;
    if (game.player.dead) return false;

    const dist = this.distanceTo(targetPos);
    if (dist > this.gun.range) return false;

    if (this.burstLeft <= 0) {
      if (now < this.nextBurstAt) return false;
      this.burstLeft = randInt(this.gun.burstMin, this.gun.burstMax);
      this.nextShotAt = now;
    }
    if (now < this.nextShotAt) return false;

    // Don't shoot through walls.
    const from = this.gunPosition();
    if (!game.world.collision.lineOfSight(from, targetPos, 0.3)) return false;

    this.burstLeft--;
    this.nextShotAt = now + 60 / this.gun.rpm;
    if (this.burstLeft <= 0) this.nextBurstAt = now + rand(this.gun.pauseMin, this.gun.pauseMax);

    this._fireShot(from, targetPos, dist);
    return true;
  }

  _fireShot(from, targetPos, dist) {
    const game = this.game;
    const hit = Math.random() < this.computeAccuracy(dist);

    const aim = this._aim.copy(targetPos);
    if (!hit) {
      // Visible near miss so the player can read where fire is coming from.
      aim.x += rand(-1, 1) * clamp(dist * 0.045, 0.35, 2.4);
      aim.y += rand(-0.6, 1.1);
      aim.z += rand(-1, 1) * clamp(dist * 0.045, 0.35, 2.4);
    }
    const dir = this._dir.copy(aim).sub(from).normalize();

    game.effects.muzzleFlash(from, dir, 0.75, dist < 45);
    game.audio.gunshot(this.gun.sound, this.position, false);

    if (hit) {
      game.effects.tracer(from, targetPos);
      game.player.takeDamage(this.gun.damage * rand(0.85, 1.2), this.position, 'bullet');
    } else {
      const r = game.world.collision.raycast(from, dir, this.gun.range);
      const end = r.hit ? r.point : this._aim.copy(from).addScaledVector(dir, this.gun.range);
      game.effects.tracer(from, end);
      if (r.hit) game.effects.bulletImpact(r.point, r.normal, r.tag);
    }
    // Return fire is a crime scene of its own - it draws attention.
    game.npcs?.reportNoise(this.position, 45, 'gunshot', this);
  }

  /** Sidestep and shuffle so firefights don't become two statues. */
  updateCombatMovement(dt, targetPos, preferredRange = 14) {
    const dist = this.distanceTo(targetPos);
    this.strafeTimer -= dt;
    this.repositionTimer -= dt;

    if (this.strafeTimer <= 0) {
      this.strafeTimer = rand(0.9, 2.2);
      if (chance(0.45)) this.strafeDir = -this.strafeDir;
    }

    this.faceTowards(targetPos.x, targetPos.z, dt, 8);
    this.aimPitch = clamp((targetPos.y - (this.position.y + 1.4)) / Math.max(dist, 1), -0.6, 0.6);

    if (dist > preferredRange * 1.35) {
      // close the gap
      this.moveTowards(targetPos.x, targetPos.z, dt, this.maxSpeed, preferredRange);
      this.yaw = damp(this.yaw, this.targetYaw, 9, dt);
    } else if (dist < preferredRange * 0.55) {
      // back off
      const dx = this.position.x - targetPos.x, dz = this.position.z - targetPos.z;
      const l = Math.hypot(dx, dz) || 1;
      this.moveTowards(this.position.x + (dx / l) * 6, this.position.z + (dz / l) * 6, dt, this.maxSpeed * 0.8, 0.5);
      this.faceTowards(targetPos.x, targetPos.z, dt, 8);
    } else {
      // strafe around the target
      const dx = targetPos.x - this.position.x, dz = targetPos.z - this.position.z;
      const l = Math.hypot(dx, dz) || 1;
      const px = -dz / l * this.strafeDir, pz = dx / l * this.strafeDir;
      const sx = this.position.x + px * 4, sz = this.position.z + pz * 4;
      if (this.game.world.collision.isClear(sx, this.position.y, sz, this.radius, this.height * 0.9)) {
        this.moveTowards(sx, sz, dt, this.maxSpeed * 0.55, 0.4);
      } else {
        this.strafeDir = -this.strafeDir;
        this.stopMoving(dt);
      }
      this.faceTowards(targetPos.x, targetPos.z, dt, 9);
    }
  }

  /** Remember where the target was last seen so we can search there. */
  updateAwareness(dt, targetPos, range, coneCos) {
    const sees = this.canSee(targetPos, range, coneCos);
    this.seesTarget = sees;
    if (sees) {
      this.seeTimer += dt;
      this.loseTimer = 0;
      this.lastKnownPlayer.copy(targetPos);
      this.hasLastKnown = true;
    } else {
      this.seeTimer = 0;
      this.loseTimer += dt;
    }
    return sees;
  }
}
