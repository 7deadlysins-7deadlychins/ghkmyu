// Gang enemies: PATROL -> SUSPICIOUS -> ATTACK -> SEARCH -> PATROL
import { Combatant } from './Combatant.js';
import { STATE } from './Character.js';
import { rand, chance, clamp, damp, randInt, TAU } from '../core/Utils.js';

const GANG_SHIRTS = [0x53306b, 0x2b4a6b, 0x6b2b2b, 0x2b6b3f, 0x4a4a2b];

export class Enemy extends Combatant {
  constructor(game, camp = null) {
    super(game, 'enemy');
    this.camp = camp;
    this.maxHealth = 100;
    this.health = 100;
    this.maxSpeed = rand(3.6, 4.6);
    this.state = STATE.PATROL;
    this.patrolPoint = { x: 0, z: 0 };
    this.searchTimer = 0;
    this.suspicionPoint = { x: 0, z: 0 };
    this.colors.torso = GANG_SHIRTS[randInt(0, GANG_SHIRTS.length - 1)];
    this.colors.armL = this.colors.armR = this.colors.torso;
    this.colors.gun = 0x22252a;
    this.missionTag = null;

    const tier = Math.random();
    if (tier < 0.35) {
      this.gun = { damage: 11, rpm: 300, accuracy: 0.44, range: 52, sound: 'pistol', burstMin: 2, burstMax: 3, pauseMin: 1.4, pauseMax: 2.8 };
    } else if (tier < 0.8) {
      this.gun = { damage: 7, rpm: 640, accuracy: 0.40, range: 62, sound: 'smg', burstMin: 4, burstMax: 7, pauseMin: 1.5, pauseMax: 3.0 };
    } else {
      this.gun = { damage: 13, rpm: 420, accuracy: 0.48, range: 78, sound: 'rifle', burstMin: 3, burstMax: 5, pauseMin: 1.8, pauseMax: 3.4 };
      this.maxHealth = this.health = 120;
    }
  }

  spawn(x, z, y = null) {
    super.spawn(x, z, y);
    this.state = STATE.PATROL;
    this.pickPatrolPoint();
    this.yaw = rand(0, TAU);
    this.hasLastKnown = false;
  }

  pickPatrolPoint() {
    const c = this.camp;
    const r = c ? c.radius * 0.8 : 16;
    const cx = c ? c.x : this.position.x;
    const cz = c ? c.z : this.position.z;
    const a = rand(0, TAU), d = rand(3, r);
    this.patrolPoint.x = cx + Math.cos(a) * d;
    this.patrolPoint.z = cz + Math.sin(a) * d;
  }

  onBlocked() {
    if (this.state === STATE.PATROL) this.pickPatrolPoint();
  }

  onNoise(pos, type, strength, source) {
    if (this.dead) return;
    if (source === this) return;
    if (type !== 'gunshot' && type !== 'explosion') return;
    if (this.state === STATE.ATTACK) return;
    this.suspicionPoint.x = pos.x;
    this.suspicionPoint.z = pos.z;
    this.hasLastKnown = true;
    this.lastKnownPlayer.set(pos.x, 1, pos.z);
    if (this.state === STATE.PATROL || this.state === STATE.IDLE) {
      this.state = STATE.SUSPICIOUS;
      this.stateTime = 0;
      this.alertTimer = this.reactionDelay;
    }
  }

  onDamaged(amount, dir, source) {
    // Getting shot from behind still tells you roughly where it came from.
    const p = this.game.player.position;
    this.lastKnownPlayer.copy(p);
    this.hasLastKnown = true;
    if (this.state !== STATE.ATTACK) {
      this.state = STATE.ALERT;
      this.stateTime = 0;
      this.alertTimer = this.reactionDelay * 0.5;
      this.game.audio.bark(this.position, 'alert');
    }
  }

  onDeath() {
    this.game.missions?.onEnemyKilled(this);
  }

  update(dt) {
    if (this.dead) { this.deadTime += dt; return; }
    this.stateTime += dt;

    const player = this.game.player;
    const targetPos = this.game.npcs.playerEye;   // refreshed once per frame
    const sees = !player.dead && this.updateAwareness(dt, targetPos, 70, -0.15);
    const dist = this.distanceTo(player.position);

    switch (this.state) {
      case STATE.PATROL: {
        const arrived = this.moveTowards(this.patrolPoint.x, this.patrolPoint.z, dt, this.maxSpeed * 0.35, 1.5);
        if (arrived) {
          if (chance(0.5)) { this.state = STATE.IDLE; this.stateTime = 0; }
          else this.pickPatrolPoint();
        }
        if (sees && this.seeTimer > this.reactionDelay) this._engage();
        break;
      }
      case STATE.IDLE: {
        this.stopMoving(dt);
        this.headYaw = Math.sin(this.stateTime * 0.8) * 0.8;
        if (this.stateTime > rand(1.5, 4)) { this.state = STATE.PATROL; this.headYaw = 0; this.pickPatrolPoint(); }
        if (sees && this.seeTimer > this.reactionDelay) this._engage();
        break;
      }
      case STATE.SUSPICIOUS: {
        this.faceTowards(this.suspicionPoint.x, this.suspicionPoint.z, dt, 4);
        if (this.stateTime > this.alertTimer) {
          this.moveTowards(this.suspicionPoint.x, this.suspicionPoint.z, dt, this.maxSpeed * 0.6, 4);
        } else {
          this.stopMoving(dt);
        }
        if (sees && this.seeTimer > this.reactionDelay * 0.6) this._engage();
        if (this.stateTime > 7) { this.state = STATE.SEARCH; this.stateTime = 0; this.searchTimer = 8; }
        break;
      }
      case STATE.ALERT: {
        // Snapping onto the target before opening fire.
        this.faceTowards(player.position.x, player.position.z, dt, 6);
        this.stopMoving(dt);
        if (this.stateTime > this.alertTimer) {
          if (sees) this._engage();
          else { this.state = STATE.SEARCH; this.stateTime = 0; this.searchTimer = 9; }
        }
        break;
      }
      case STATE.ATTACK: {
        if (sees) {
          this.updateCombatMovement(dt, player.position, 15);
          this.updateShooting(dt, targetPos);
          this.loseTimer = 0;
        } else {
          // Lost sight: hold briefly, then go looking.
          this.faceTowards(this.lastKnownPlayer.x, this.lastKnownPlayer.z, dt, 6);
          this.stopMoving(dt);
          if (this.loseTimer > 2.2) {
            this.state = STATE.SEARCH;
            this.stateTime = 0;
            this.searchTimer = 12;
          }
        }
        if (dist > this.gun.range * 1.6) {
          this.moveTowards(player.position.x, player.position.z, dt, this.maxSpeed, 3);
        }
        break;
      }
      case STATE.SEARCH: {
        this.searchTimer -= dt;
        if (sees && this.seeTimer > this.reactionDelay * 0.5) { this._engage(); break; }
        const t = this.hasLastKnown ? this.lastKnownPlayer : this.patrolPoint;
        const arrived = this.moveTowards(t.x, t.z, dt, this.maxSpeed * 0.75, 2.5);
        if (arrived) {
          // Sweep the area around the last known position.
          this.headYaw = Math.sin(this.stateTime * 1.6) * 1.1;
          if (chance(dt * 0.8)) {
            const a = rand(0, TAU), d = rand(4, 14);
            this.lastKnownPlayer.x += Math.cos(a) * d;
            this.lastKnownPlayer.z += Math.sin(a) * d;
          }
        }
        if (this.searchTimer <= 0) {
          this.state = STATE.PATROL;
          this.headYaw = 0;
          this.hasLastKnown = false;
          this.pickPatrolPoint();
        }
        break;
      }
      default:
        this.state = STATE.PATROL;
        break;
    }

    this.yaw = damp(this.yaw, this.targetYaw, 8, dt);
  }

  _engage() {
    if (this.state !== STATE.ATTACK) {
      this.game.audio.bark(this.position, 'alert');
      this.game.npcs?.alertNearbyEnemies(this, this.game.player.position);
    }
    this.state = STATE.ATTACK;
    this.stateTime = 0;
    this.nextBurstAt = this.game.elapsed + this.reactionDelay;
  }
}
