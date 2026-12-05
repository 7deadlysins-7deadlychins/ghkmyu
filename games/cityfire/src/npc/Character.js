// Shared base for every humanoid in the city: movement, pose, health, hitboxes.
import * as THREE from 'three';
import { clamp, lerp, damp, rand, randInt, pick, angleDelta, moveAngleTowards, TAU } from '../core/Utils.js';

export const SKIN = [0xf0c8a0, 0xd9a879, 0xa8724a, 0x7a4d30, 0x54331f, 0xe8b98c];
export const SHIRTS = [0x3d6fb5, 0xb54a3d, 0x4ab56f, 0xb5a03d, 0x8a4ab5, 0x2f3d4a, 0xd0d4d8, 0xb56f3d, 0x3db5a8];
export const PANTS = [0x2f3540, 0x3a3f4a, 0x4a3f2f, 0x22252b, 0x50505a, 0x2b3a2b];
export const HAIR = [0x1a1410, 0x3a2a18, 0x6a4a28, 0x8a7a5a, 0x2a2a2a, 0x9a3a1a];

export const STATE = {
  IDLE: 'IDLE', WANDER: 'WANDER', FLEE: 'FLEE', INVESTIGATE: 'INVESTIGATE',
  COMBAT: 'COMBAT', DEAD: 'DEAD', PATROL: 'PATROL', SUSPICIOUS: 'SUSPICIOUS',
  ALERT: 'ALERT', SEARCH: 'SEARCH', CHASE: 'CHASE', ARREST: 'ARREST', COWER: 'COWER',
  ATTACK: 'ATTACK',
};

let NEXT_ID = 1;

export class Character {
  constructor(game, kind = 'ped') {
    this.game = game;
    this.id = NEXT_ID++;
    this.kind = kind;                  // 'ped' | 'enemy' | 'police'

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.targetYaw = 0;
    this.radius = 0.36;
    this.height = 1.82;
    this.scale = 1;

    this.health = 100;
    this.maxHealth = 100;
    this.dead = false;
    this.deadTime = 0;
    this.deathAngle = 0;
    this.deathProgress = 0;

    this.state = STATE.IDLE;
    this.stateTime = 0;
    this.walkPhase = rand(0, TAU);
    this.speed = 0;
    this.maxSpeed = 1.5;
    this.reactionDelay = rand(0.12, 0.5);
    this.alertTimer = 0;

    this.target = new THREE.Vector3();      // where we're walking
    this.hasTarget = false;
    this.lastKnownPlayer = new THREE.Vector3();
    this.hasLastKnown = false;

    this.renderIndex = -1;
    this.hasGun = false;
    this.active = true;
    this.blockedTimer = 0;
    this.avoidSign = Math.random() < 0.5 ? -1 : 1;
    this.repathTimer = 0;
    this.path = [];
    this.pathIndex = 0;

    this.colors = {
      head: pick(SKIN), torso: pick(SHIRTS), hips: pick(PANTS),
      armL: pick(SKIN), armR: pick(SKIN), legL: pick(PANTS), legR: pick(PANTS),
      gun: 0x2a2d32,
    };
    // Sleeves: half the time arms match the shirt.
    if (Math.random() < 0.55) {
      this.colors.armL = this.colors.armR = this.colors.torso;
    }
    this.colors.legR = this.colors.legL;

    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
  }

  // -------------------------------------------------------------- lifecycle
  spawn(x, z, y = null) {
    const col = this.game.world.collision;
    this.position.set(x, y ?? col.groundHeightAt(x, z), z);
    this.velocity.set(0, 0, 0);
    this.dead = false;
    this.deadTime = 0;
    this.deathProgress = 0;
    this.health = this.maxHealth;
    this.active = true;
    this.scale = rand(0.93, 1.06);
  }

  get eyeY() { return this.position.y + this.height * 0.9 * this.scale; }

  eyePosition(out = this._tmp2) {
    return out.set(this.position.x, this.eyeY, this.position.z);
  }
  centerPosition(out = this._tmp2) {
    return out.set(this.position.x, this.position.y + this.height * 0.58 * this.scale, this.position.z);
  }

  get forward() { return this._tmp.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); }

  distanceTo(pos) {
    const dx = this.position.x - pos.x, dz = this.position.z - pos.z;
    return Math.sqrt(dx * dx + dz * dz);
  }

  // ------------------------------------------------------------- perception
  /** Can this character see the given world point right now? */
  canSee(pos, range = 45, halfAngleCos = -0.2) {
    if (this.dead) return false;
    const d = this.distanceTo(pos);
    if (d > range) return false;
    const dx = pos.x - this.position.x, dz = pos.z - this.position.z;
    const inv = 1 / (Math.hypot(dx, dz) || 1e-5);
    const f = this.forward;
    const dot = (dx * inv) * f.x + (dz * inv) * f.z;
    if (dot < halfAngleCos) return false;
    return this.game.world.collision.lineOfSight(this.eyePosition(), pos, 0.5);
  }

  // ------------------------------------------------------------------ move
  /** Steer toward a world point. Returns true when close enough. */
  moveTowards(x, z, dt, speed, arrive = 1.2) {
    const dx = x - this.position.x, dz = z - this.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < arrive) { this.speed = damp(this.speed, 0, 8, dt); return true; }

    let dirX = dx / dist, dirZ = dz / dist;

    // Cheap obstacle avoidance: if the way ahead is blocked, slide sideways.
    const col = this.game.world.collision;
    const probe = 1.5;
    if (!col.isClear(this.position.x + dirX * probe, this.position.y, this.position.z + dirZ * probe, this.radius, this.height * 0.9)) {
      const sx = -dirZ * this.avoidSign, sz = dirX * this.avoidSign;
      if (col.isClear(this.position.x + sx * probe, this.position.y, this.position.z + sz * probe, this.radius, this.height * 0.9)) {
        dirX = dirX * 0.35 + sx * 0.9;
        dirZ = dirZ * 0.35 + sz * 0.9;
        const l = Math.hypot(dirX, dirZ) || 1;
        dirX /= l; dirZ /= l;
      } else {
        this.avoidSign = -this.avoidSign;
      }
    }

    this.targetYaw = Math.atan2(-dirX, -dirZ);
    this.speed = damp(this.speed, speed, 7, dt);

    const prevX = this.position.x, prevZ = this.position.z;
    this.position.x += dirX * this.speed * dt;
    this.position.z += dirZ * this.speed * dt;

    this._resolve(dt);

    // Stuck detection
    const moved = Math.hypot(this.position.x - prevX, this.position.z - prevZ);
    if (moved < this.speed * dt * 0.25) {
      this.blockedTimer += dt;
      if (this.blockedTimer > 0.5) {
        this.avoidSign = -this.avoidSign;
        this.blockedTimer = 0;
        this.onBlocked?.();
      }
    } else {
      this.blockedTimer = 0;
    }
    return false;
  }

  _resolve(dt) {
    const col = this.game.world.collision;
    // gravity
    this.velocity.y -= 20 * dt;
    this.position.y += this.velocity.y * dt;
    const { groundY } = col.resolveActor(this.position, this.radius, this.height * this.scale, 0.5);
    if (this.position.y <= groundY) {
      this.position.y = groundY;
      this.velocity.y = 0;
    }
    // Keep NPCs inside the world.
    this.position.x = clamp(this.position.x, -608, 608);
    this.position.z = clamp(this.position.z, -608, 608);
  }

  faceTowards(x, z, dt, rate = 7) {
    this.targetYaw = Math.atan2(-(x - this.position.x), -(z - this.position.z));
    this.yaw = moveAngleTowards(this.yaw, this.targetYaw, rate * dt);
  }

  stopMoving(dt) {
    this.speed = damp(this.speed, 0, 9, dt);
    this._resolve(dt);
  }

  // ---------------------------------------------------------------- damage
  /** Returns true if this hit killed the character. */
  takeDamage(amount, dir, zone = 'torso', source = 'player') {
    if (this.dead) return false;
    this.health -= amount;
    this.lastHitBy = source;
    this.onDamaged?.(amount, dir, source);
    if (this.health <= 0) {
      this.die(dir);
      return true;
    }
    return false;
  }

  die(dir) {
    if (this.dead) return;
    this.dead = true;
    this.state = STATE.DEAD;
    this.deadTime = 0;
    this.speed = 0;
    // Fall away from the shot.
    const d = dir ? Math.atan2(dir.x, dir.z) : Math.random() * TAU;
    this.deathAngle = angleDelta(this.yaw, d) > 0 ? 1 : -1;
    this.game.audio.bark(this.position, 'death');
    this.onDeath?.();
  }

  // ----------------------------------------------------------------- pose
  /**
   * Writes this character's pose into the shared rig, then into the instanced
   * renderer. Called once per frame per visible character.
   */
  pose(rig, renderer, dt) {
    const root = rig.root;
    const j = rig.joints;

    if (this.dead) {
      this.deathProgress = Math.min(1, this.deathProgress + dt * 2.6);
      const t = easeOutBack(this.deathProgress);
      root.position.set(this.position.x, this.position.y, this.position.z);
      root.rotation.set(0, this.yaw, this.deathAngle * t * (Math.PI / 2) * 0.98);
      root.scale.setScalar(this.scale);
      // Limbs slacken.
      const s = 1 - t;
      j.legL.rotation.set(-0.4 * t, 0, 0.2 * t);
      j.legR.rotation.set(0.25 * t, 0, -0.15 * t);
      j.armL.rotation.set(0.5 * t, 0, 0.8 * t);
      j.armR.rotation.set(0.3 * t, 0, -0.9 * t);
      j.torso.rotation.set(0.2 * t, 0, 0);
      j.head.rotation.set(0.4 * t, 0, 0);
      j.hips.position.y = 0.92 - 0.42 * t;
      rig.update();
      renderer.write(this.renderIndex, rig, false);
      return;
    }

    // walk cycle
    const moveAmount = clamp(this.speed / 2.2, 0, 1.6);
    this.walkPhase += dt * (2.6 + this.speed * 2.4);
    const swing = Math.sin(this.walkPhase) * 0.62 * moveAmount;
    const swing2 = Math.sin(this.walkPhase + Math.PI) * 0.62 * moveAmount;
    const bounce = Math.abs(Math.sin(this.walkPhase)) * 0.045 * moveAmount;

    root.position.set(this.position.x, this.position.y + bounce, this.position.z);
    root.rotation.set(0, this.yaw, 0);
    root.scale.setScalar(this.scale);

    j.hips.position.y = 0.92;
    j.hips.rotation.set(0, 0, 0);
    j.legL.rotation.set(swing, 0, 0);
    j.legR.rotation.set(swing2, 0, 0);
    j.torso.rotation.set(this.torsoLean ?? 0, Math.sin(this.walkPhase) * 0.06 * moveAmount, 0);
    j.head.rotation.set(this.headPitch ?? 0, this.headYaw ?? 0, 0);

    if (this.hasGun && (this.state === STATE.COMBAT || this.state === STATE.ALERT ||
        this.state === STATE.CHASE || this.state === STATE.ATTACK)) {
      // Weapon raised: both arms forward.
      const aim = -1.45 + (this.aimPitch ?? 0);
      j.armR.rotation.set(aim, 0, -0.18);
      j.armL.rotation.set(aim * 0.85, 0, 0.34);
    } else if (this.state === STATE.FLEE || this.state === STATE.COWER) {
      j.armR.rotation.set(-2.4 + Math.sin(this.walkPhase * 2) * 0.25, 0, -0.5);
      j.armL.rotation.set(-2.4 + Math.sin(this.walkPhase * 2 + 1) * 0.25, 0, 0.5);
    } else {
      j.armR.rotation.set(swing2 * 0.75, 0, -0.08);
      j.armL.rotation.set(swing * 0.75, 0, 0.08);
    }

    rig.update();
    renderer.write(this.renderIndex, rig, this.hasGun);
  }
}

function easeOutBack(t) {
  return 1 - Math.pow(1 - t, 2.4);
}
