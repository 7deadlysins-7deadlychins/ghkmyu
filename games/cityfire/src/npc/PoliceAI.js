// Police officers. At one star they try to arrest you; above that they shoot.
// They only know where you are while they can see you - otherwise they work
// from the wanted system's shared last-known position.
import { Combatant } from './Combatant.js';
import { STATE } from './Character.js';
import { rand, chance, clamp, damp, TAU } from '../core/Utils.js';

export class Police extends Combatant {
  constructor(game) {
    super(game, 'police');
    this.maxHealth = 120;
    this.health = 120;
    this.maxSpeed = rand(4.4, 5.2);
    this.state = STATE.SEARCH;
    this.colors.torso = 0x1e3559;
    this.colors.armL = this.colors.armR = 0x1e3559;
    this.colors.legL = this.colors.legR = 0x22252e;
    this.colors.hips = 0x22252e;
    this.colors.gun = 0x1a1c20;
    this.arrestTimer = 0;
    this.searchAnchor = { x: 0, z: 0 };
    this.shoutCooldown = 0;
    this.fromVehicle = null;

    this.gun = {
      damage: 10, rpm: 340, accuracy: 0.46, range: 65, sound: 'pistol',
      burstMin: 2, burstMax: 4, pauseMin: 1.1, pauseMax: 2.2,
    };
  }

  /** Higher wanted levels field better-equipped officers. */
  applyWantedTier(level) {
    if (level >= 4) {
      this.gun = { damage: 14, rpm: 560, accuracy: 0.55, range: 85, sound: 'rifle', burstMin: 4, burstMax: 7, pauseMin: 1.0, pauseMax: 1.9 };
      this.maxHealth = this.health = 165;
      this.colors.torso = this.colors.armL = this.colors.armR = 0x24262b;
    } else if (level >= 3) {
      this.gun = { damage: 11, rpm: 620, accuracy: 0.50, range: 72, sound: 'smg', burstMin: 4, burstMax: 6, pauseMin: 1.1, pauseMax: 2.1 };
      this.maxHealth = this.health = 140;
    }
  }

  onDamaged(amount, dir, source) {
    this.game.wanted?.onPoliceAttacked();
    this.lastKnownPlayer.copy(this.game.player.position);
    this.hasLastKnown = true;
    if (this.state !== STATE.ATTACK) {
      this.state = STATE.ATTACK;
      this.stateTime = 0;
      this.nextBurstAt = this.game.elapsed + this.reactionDelay * 0.5;
    }
  }

  onDeath() {
    this.game.wanted?.onPoliceKilled(this);
  }

  onBlocked() {
    if (this.state === STATE.SEARCH) {
      this.searchAnchor.x += rand(-8, 8);
      this.searchAnchor.z += rand(-8, 8);
    }
  }

  update(dt) {
    if (this.dead) { this.deadTime += dt; return; }
    this.stateTime += dt;
    this.shoutCooldown -= dt;

    const game = this.game;
    const player = game.player;
    const wanted = game.wanted;
    const level = wanted ? wanted.level : 0;
    const targetPos = game.npcs.playerEye;

    if (level <= 0 || player.dead) {
      // Stand down.
      this.stopMoving(dt);
      this.yaw = damp(this.yaw, this.targetYaw, 5, dt);
      return;
    }

    const sees = this.updateAwareness(dt, targetPos, 75, -0.25);
    if (sees) wanted.reportSighting(player.position, this);

    const dist = this.distanceTo(player.position);
    const lethal = level >= 2;

    if (sees && this.shoutCooldown <= 0) {
      game.audio.bark(this.position, 'alert');
      this.shoutCooldown = rand(4, 9);
    }

    // ---- state selection --------------------------------------------------
    if (sees) {
      this.state = (lethal || player.inVehicle) ? STATE.ATTACK : STATE.ARREST;
    } else if (this.state === STATE.ATTACK || this.state === STATE.ARREST) {
      if (this.loseTimer > 2.5) {
        this.state = STATE.SEARCH;
        this.stateTime = 0;
        const sp = wanted.searchPoint;
        this.searchAnchor.x = sp.x + rand(-8, 8);
        this.searchAnchor.z = sp.z + rand(-8, 8);
      }
    }

    switch (this.state) {
      case STATE.ATTACK: {
        this.updateCombatMovement(dt, player.position, level >= 3 ? 12 : 16);
        this.updateShooting(dt, targetPos);
        break;
      }
      case STATE.ARREST: {
        // Close in, weapon drawn but held.
        this.faceTowards(player.position.x, player.position.z, dt, 8);
        if (dist > 1.9) {
          this.moveTowards(player.position.x, player.position.z, dt, this.maxSpeed, 1.6);
          this.arrestTimer = 0;
        } else {
          this.stopMoving(dt);
          this.arrestTimer += dt;
          if (this.arrestTimer > 1.1 && !player.inVehicle) {
            game.onArrested?.(this);
            this.arrestTimer = -99;
          }
        }
        break;
      }
      case STATE.SEARCH:
      default: {
        const sp = wanted.searchPoint;
        // Drift the anchor toward the dispatch point so cops sweep the area.
        this.searchAnchor.x = damp(this.searchAnchor.x, sp.x + Math.cos(this.id * 2.4) * wanted.searchRadius * 0.55, 0.6, dt);
        this.searchAnchor.z = damp(this.searchAnchor.z, sp.z + Math.sin(this.id * 2.4) * wanted.searchRadius * 0.55, 0.6, dt);
        const arrived = this.moveTowards(this.searchAnchor.x, this.searchAnchor.z, dt, this.maxSpeed * 0.8, 3);
        if (arrived) {
          this.headYaw = Math.sin(this.stateTime * 1.4) * 1.2;
          if (chance(dt * 1.2)) {
            const a = rand(0, TAU), d = rand(6, wanted.searchRadius);
            this.searchAnchor.x = sp.x + Math.cos(a) * d;
            this.searchAnchor.z = sp.z + Math.sin(a) * d;
          }
        }
        break;
      }
    }

    this.yaw = damp(this.yaw, this.targetYaw, 9, dt);
  }
}
