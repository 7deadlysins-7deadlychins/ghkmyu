// Civilians: wander the sidewalks, panic at gunfire, sometimes call the police.
import { Character, STATE } from './Character.js';
import { CITY } from '../world/CityLayout.js';
import { rand, chance, clamp, damp, randInt, TAU } from '../core/Utils.js';

export class Pedestrian extends Character {
  constructor(game) {
    super(game, 'ped');
    this.maxHealth = 60;
    this.health = 60;
    this.walkSpeed = rand(1.15, 1.95);
    this.runSpeed = rand(4.2, 5.6);
    this.maxSpeed = this.walkSpeed;
    this.state = STATE.WANDER;
    this.idleTime = 0;
    this.fleeTime = 0;
    this.callsPolice = chance(0.35);
    this.hasCalled = false;
    this.barkCooldown = 0;
    this.hasGun = false;
    this.panicSource = { x: 0, z: 0 };
  }

  spawn(x, z, y = null) {
    super.spawn(x, z, y);
    this.state = STATE.WANDER;
    this.hasCalled = false;
    this.maxSpeed = this.walkSpeed;
    this.pickWanderTarget();
    this.yaw = rand(0, TAU);
  }

  /** Pick a spot on a nearby sidewalk to stroll toward. */
  pickWanderTarget() {
    const layout = this.game.world.layout;
    const i = clamp(Math.floor((this.position.x + CITY.HALF) / CITY.CELL) + randInt(-1, 1), 0, CITY.LINES - 2);
    const j = clamp(Math.floor((this.position.z + CITY.HALF) / CITY.CELL) + randInt(-1, 1), 0, CITY.LINES - 2);
    const b = layout.blockAt.get(`${i},${j}`);
    if (!b) { this.hasTarget = false; return; }

    // A point on the block's sidewalk ring.
    const inset = 1.8;
    const side = randInt(0, 3);
    const t = rand(0.12, 0.88);
    let x, z;
    if (side === 0) { x = b.padX0 + (b.padX1 - b.padX0) * t; z = b.padZ0 + inset; }
    else if (side === 1) { x = b.padX0 + (b.padX1 - b.padX0) * t; z = b.padZ1 - inset; }
    else if (side === 2) { x = b.padX0 + inset; z = b.padZ0 + (b.padZ1 - b.padZ0) * t; }
    else { x = b.padX1 - inset; z = b.padZ0 + (b.padZ1 - b.padZ0) * t; }
    this.target.set(x, 0, z);
    this.hasTarget = true;
  }

  onBlocked() {
    if (this.state === STATE.WANDER) this.pickWanderTarget();
  }

  /** Called by NPCManager when something loud happens nearby. */
  onNoise(pos, type, strength) {
    if (this.dead) return;
    if (type === 'gunshot' || type === 'explosion' || type === 'crash') {
      this.panic(pos, type === 'gunshot' ? rand(7, 13) : rand(5, 9));
    } else if (this.state === STATE.WANDER && chance(0.3)) {
      this.state = STATE.INVESTIGATE;
      this.stateTime = 0;
      this.target.set(pos.x, 0, pos.z);
    }
  }

  panic(fromPos, duration = 8) {
    if (this.dead) return;
    if (this.state !== STATE.FLEE) {
      this.game.audio.bark(this.position, 'panic');
      // Some civilians phone it in - that's how the cops learn about you.
      if (this.callsPolice && !this.hasCalled) {
        this.hasCalled = true;
        this.game.wanted?.onWitnessCall(this.position);
      }
    }
    this.state = STATE.FLEE;
    this.fleeTime = duration;
    this.maxSpeed = this.runSpeed;
    this.panicSource.x = fromPos.x;
    this.panicSource.z = fromPos.z;
    this.hasTarget = false;
  }

  onDamaged(amount, dir, source) {
    this.panic(this.game.player.position, rand(10, 16));
    this.game.audio.bark(this.position, 'panic');
  }

  update(dt) {
    if (this.dead) {
      this.deadTime += dt;
      return;
    }
    this.stateTime += dt;
    this.barkCooldown -= dt;

    switch (this.state) {
      case STATE.WANDER: {
        this.maxSpeed = this.walkSpeed;
        if (!this.hasTarget) { this.pickWanderTarget(); break; }
        const arrived = this.moveTowards(this.target.x, this.target.z, dt, this.walkSpeed, 1.4);
        if (arrived) {
          if (chance(0.35)) {
            this.state = STATE.IDLE;
            this.idleTime = rand(1.5, 5);
            this.stateTime = 0;
          } else {
            this.pickWanderTarget();
          }
        }
        break;
      }
      case STATE.IDLE: {
        this.stopMoving(dt);
        this.headYaw = Math.sin(this.stateTime * 0.7) * 0.6;
        if (this.stateTime > this.idleTime) {
          this.state = STATE.WANDER;
          this.headYaw = 0;
          this.pickWanderTarget();
        }
        break;
      }
      case STATE.INVESTIGATE: {
        this.faceTowards(this.target.x, this.target.z, dt, 3);
        this.stopMoving(dt);
        if (this.stateTime > rand(2, 4)) {
          this.state = STATE.WANDER;
          this.pickWanderTarget();
        }
        break;
      }
      case STATE.FLEE: {
        this.fleeTime -= dt;
        this.maxSpeed = this.runSpeed;
        // run directly away from whatever scared us
        const dx = this.position.x - this.panicSource.x;
        const dz = this.position.z - this.panicSource.z;
        const l = Math.hypot(dx, dz) || 1;
        const tx = this.position.x + (dx / l) * 14;
        const tz = this.position.z + (dz / l) * 14;
        this.moveTowards(tx, tz, dt, this.runSpeed, 0.5);
        this.yaw = damp(this.yaw, this.targetYaw, 10, dt);
        if (this.barkCooldown <= 0 && chance(0.02)) {
          this.game.audio.bark(this.position, 'panic');
          this.barkCooldown = rand(1.5, 4);
        }
        if (this.fleeTime <= 0) {
          this.state = chance(0.4) ? STATE.COWER : STATE.WANDER;
          this.stateTime = 0;
          this.maxSpeed = this.walkSpeed;
          this.pickWanderTarget();
        }
        break;
      }
      case STATE.COWER: {
        this.stopMoving(dt);
        this.torsoLean = 0.55;
        if (this.stateTime > rand(3, 7)) {
          this.state = STATE.WANDER;
          this.torsoLean = 0;
          this.pickWanderTarget();
        }
        break;
      }
      default:
        this.state = STATE.WANDER;
        break;
    }

    this.yaw = damp(this.yaw, this.targetYaw, this.state === STATE.FLEE ? 11 : 6, dt);
  }
}
