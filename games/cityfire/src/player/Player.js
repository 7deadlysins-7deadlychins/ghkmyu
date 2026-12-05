// First-person controller: movement, collision, camera feel, health.
import * as THREE from 'three';
import { clamp, lerp, damp, TAU, rand } from '../core/Utils.js';

const STAND_H = 1.80;
const CROUCH_H = 1.15;
const EYE_OFFSET = -0.14;     // eyes sit just below the top of the capsule
const RADIUS = 0.42;

export class Player {
  constructor(game) {
    this.game = game;
    this.camera = game.camera;

    this.position = new THREE.Vector3(0, 0.2, 0);   // feet
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;

    this.height = STAND_H;
    this.targetHeight = STAND_H;
    this.radius = RADIUS;

    this.grounded = false;
    this.groundY = 0;
    this.coyote = 0;
    this.jumpCooldown = 0;
    this.crouching = false;
    this.sprinting = false;
    this.aiming = false;
    this.wantJump = false;

    this.health = 100;
    this.maxHealth = 100;
    this.armor = 0;
    this.maxArmor = 100;
    this.dead = false;
    this.regenTimer = 0;
    this.lastDamageDir = new THREE.Vector3();
    this.lastDamageTime = -99;

    // camera feel
    this.bobT = 0;
    this.bobAmount = 0;
    this.landDip = 0;
    this.landDipVel = 0;
    this.shake = 0;
    this.shakeOffset = new THREE.Vector3();
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.recoilVelP = 0;
    this.recoilVelY = 0;
    this.roll = 0;
    this.enableBob = true;
    this.baseFov = 78;
    this.currentFov = 78;

    this.vehicle = null;          // set while driving
    this.stepTimer = 0;
    this.noiseTimer = 0;

    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._wish = new THREE.Vector3();
    this._eye = new THREE.Vector3();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
  }

  // ------------------------------------------------------------------ state
  get eyeHeight() { return this.height + EYE_OFFSET; }

  get eyePosition() {
    return this._eye.set(this.position.x, this.position.y + this.eyeHeight, this.position.z);
  }

  /** Horizontal forward vector (unit). */
  get forward() {
    return this._fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  /** Full look direction including pitch. */
  getLookDirection(out = new THREE.Vector3()) {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp).normalize();
  }

  get inVehicle() { return this.vehicle !== null; }

  get speed2D() { return Math.hypot(this.velocity.x, this.velocity.z); }

  teleport(x, z, y = null) {
    const col = this.game.world.collision;
    const gy = y !== null ? y : col.groundHeightAt(x, z) + 0.05;
    this.position.set(x, gy, z);
    this.velocity.set(0, 0, 0);
    this.landDip = 0; this.landDipVel = 0;
  }

  // ------------------------------------------------------------------ input
  handleLook(dx, dy) {
    this.yaw -= dx;
    this.pitch = clamp(this.pitch - dy, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
    if (this.yaw > Math.PI) this.yaw -= TAU;
    if (this.yaw < -Math.PI) this.yaw += TAU;
  }

  // ----------------------------------------------------------------- update
  update(dt, input) {
    if (this.dead) { this._updateCamera(dt, true); return; }

    if (this.inVehicle) {
      // Camera is driven by the vehicle; keep the body glued to the car.
      this.position.copy(this.vehicle.position);
      this.velocity.set(0, 0, 0);
      this._decayCameraFx(dt);
      return;
    }

    const world = this.game.world;
    const col = world.collision;

    // ---- crouch --------------------------------------------------------
    const wantCrouch = input.anyDown('KeyC', 'ControlLeft', 'ControlRight');
    if (wantCrouch) {
      this.crouching = true;
    } else if (this.crouching) {
      // Only stand up if there's headroom.
      if (col.isClear(this.position.x, this.position.y + 0.1, this.position.z, this.radius * 0.9, STAND_H - 0.1)) {
        this.crouching = false;
      }
    }
    this.targetHeight = this.crouching ? CROUCH_H : STAND_H;
    this.height = damp(this.height, this.targetHeight, 12, dt);

    // ---- desired movement ----------------------------------------------
    const mx = input.moveX, mz = input.moveZ;
    const moving = mx !== 0 || mz !== 0;
    this.sprinting = input.down('ShiftLeft') && mz > 0 && !this.crouching && !this.aiming;

    const fwd = this.forward;
    this._right.set(-fwd.z, 0, fwd.x);
    const wish = this._wish.set(0, 0, 0);
    if (moving) {
      wish.addScaledVector(fwd, mz).addScaledVector(this._right, mx).normalize();
    }

    let maxSpeed = this.crouching ? 2.5 : this.sprinting ? 8.4 : 5.0;
    if (this.aiming && !this.sprinting) maxSpeed *= 0.55;
    if (mz < 0) maxSpeed *= 0.82;                 // slower backwards

    const accel = this.grounded ? 62 : 14;
    const targetVX = wish.x * maxSpeed, targetVZ = wish.z * maxSpeed;
    this.velocity.x = approach(this.velocity.x, targetVX, accel * dt);
    this.velocity.z = approach(this.velocity.z, targetVZ, accel * dt);

    // ground friction when there's no input
    if (!moving && this.grounded) {
      const f = Math.max(0, 1 - 14 * dt);
      this.velocity.x *= f;
      this.velocity.z *= f;
      if (Math.abs(this.velocity.x) < 0.02) this.velocity.x = 0;
      if (Math.abs(this.velocity.z) < 0.02) this.velocity.z = 0;
    }

    // ---- jump ------------------------------------------------------------
    this.jumpCooldown = Math.max(0, this.jumpCooldown - dt);
    this.coyote = this.grounded ? 0.12 : Math.max(0, this.coyote - dt);
    if (input.down('Space') && this.coyote > 0 && this.jumpCooldown <= 0) {
      this.velocity.y = this.crouching ? 5.0 : 6.6;
      this.grounded = false;
      this.coyote = 0;
      this.jumpCooldown = 0.28;
      this.game.audio.footstep(this.position, true, true);
    }

    // ---- gravity + integrate --------------------------------------------
    this.velocity.y -= 21 * dt;
    if (this.velocity.y < -60) this.velocity.y = -60;

    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;
    this.position.y += this.velocity.y * dt;

    // ---- collide ---------------------------------------------------------
    const { groundY } = col.resolveActor(this.position, this.radius, this.height);
    this.groundY = groundY;

    const wasGrounded = this.grounded;
    if (this.position.y <= groundY + 0.001) {
      if (!wasGrounded && this.velocity.y < -6) {
        // landing impact
        const power = clamp((-this.velocity.y - 6) / 14, 0, 1);
        this.landDipVel = -power * 9;
        this.addShake(power * 0.35);
        this.game.audio.footstep(this.position, true, true);
        if (-this.velocity.y > 19) {
          this.takeDamage(Math.round((-this.velocity.y - 19) * 4.5), null, 'fall');
        }
      }
      this.position.y = groundY;
      this.velocity.y = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }

    // ---- footsteps -------------------------------------------------------
    const spd = this.speed2D;
    if (this.grounded && spd > 0.6) {
      this.stepTimer -= dt * spd * (this.sprinting ? 0.62 : 0.55);
      if (this.stepTimer <= 0) {
        this.stepTimer = 1;
        this.game.audio.footstep(this.position, this.sprinting, true);
        // Sprinting is loud enough for nearby NPCs to notice.
        if (this.sprinting) this.game.npcs?.reportNoise(this.position, 11, 'step');
      }
    }

    this._updateCamera(dt, false);
  }

  // ---------------------------------------------------------------- camera
  _updateCamera(dt, dead) {
    const cam = this.camera;

    // head bob
    const spd = this.speed2D;
    const targetBob = this.grounded ? clamp(spd / 8, 0, 1) : 0;
    this.bobAmount = damp(this.bobAmount, targetBob, 9, dt);
    this.bobT += dt * (6.2 + spd * 0.85);

    // landing spring
    this.landDipVel += (-this.landDip * 90 - this.landDipVel * 13) * dt;
    this.landDip += this.landDipVel * dt;
    this.landDip = clamp(this.landDip, -0.55, 0.2);

    // recoil spring back to zero
    this.recoilVelP += (-this.recoilPitch * 260 - this.recoilVelP * 22) * dt;
    this.recoilPitch += this.recoilVelP * dt;
    this.recoilVelY += (-this.recoilYaw * 260 - this.recoilVelY * 22) * dt;
    this.recoilYaw += this.recoilVelY * dt;

    // shake
    this.shake = Math.max(0, this.shake - dt * 2.4);
    if (this.shake > 0.0005) {
      const s = this.shake * this.shake;
      this.shakeOffset.set(rand(-1, 1) * s * 0.6, rand(-1, 1) * s * 0.6, 0);
    } else {
      this.shakeOffset.set(0, 0, 0);
    }

    // strafe roll
    const strafe = this._right.dot(this.velocity) / 8;
    this.roll = damp(this.roll, -strafe * 0.035, 8, dt);

    const bobY = this.enableBob ? Math.sin(this.bobT * 2) * 0.055 * this.bobAmount : 0;
    const bobX = this.enableBob ? Math.cos(this.bobT) * 0.045 * this.bobAmount : 0;

    if (dead) {
      // Drop the camera to the floor and roll it over.
      cam.position.set(this.position.x, damp(cam.position.y, this.position.y + 0.45, 5, dt), this.position.z);
      this._euler.set(damp(this.pitch, -0.3, 3, dt), this.yaw, damp(this.roll, 1.25, 3, dt), 'YXZ');
      this.roll = this._euler.z;
      this.pitch = this._euler.x;
      cam.quaternion.setFromEuler(this._euler);
      return;
    }

    cam.position.set(
      this.position.x + bobX + this.shakeOffset.x,
      this.position.y + this.eyeHeight + bobY + this.landDip + this.shakeOffset.y,
      this.position.z
    );
    this._euler.set(this.pitch + this.recoilPitch, this.yaw + this.recoilYaw, this.roll, 'YXZ');
    cam.quaternion.setFromEuler(this._euler);

    // FOV: sprint punch + ADS zoom
    let targetFov = this.baseFov;
    if (this.sprinting) targetFov += 7;
    if (this.aiming) targetFov = this.baseFov * 0.72;
    this.currentFov = damp(this.currentFov, targetFov, 11, dt);
    if (Math.abs(cam.fov - this.currentFov) > 0.01) {
      cam.fov = this.currentFov;
      cam.updateProjectionMatrix();
    }
  }

  _decayCameraFx(dt) {
    this.shake = Math.max(0, this.shake - dt * 2.4);
    this.recoilPitch = damp(this.recoilPitch, 0, 14, dt);
    this.recoilYaw = damp(this.recoilYaw, 0, 14, dt);
    this.bobAmount = damp(this.bobAmount, 0, 10, dt);
    this.landDip = damp(this.landDip, 0, 10, dt);
  }

  addShake(amount) { this.shake = Math.min(1.2, this.shake + amount); }

  /**
   * `pitchKick`/`yawKick` are the springy visual punch that settles back on its
   * own; `climbPitch`/`climbYaw` permanently move the aim so the player has to
   * pull the weapon back down.
   */
  applyRecoil(pitchKick, yawKick, climbPitch = 0, climbYaw = 0) {
    this.recoilVelP += pitchKick;
    this.recoilVelY += yawKick;
    if (climbPitch) this.pitch = clamp(this.pitch + climbPitch, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
    if (climbYaw) this.yaw += climbYaw;
  }

  // ---------------------------------------------------------------- damage
  takeDamage(amount, fromPosition = null, type = 'bullet') {
    if (this.dead || amount <= 0) return;
    if (this.game.godMode) return;

    let remaining = amount;
    if (this.armor > 0) {
      const absorbed = Math.min(this.armor, remaining * 0.65);
      this.armor -= absorbed;
      remaining -= absorbed;
    }
    this.health -= remaining;
    this.regenTimer = 6;
    this.lastDamageTime = this.game.elapsed;
    if (fromPosition) this.lastDamageDir.copy(fromPosition).sub(this.position).setY(0).normalize();
    else this.lastDamageDir.set(0, 0, 0);

    this.addShake(clamp(amount / 40, 0.1, 0.6));
    this.game.ui.onPlayerDamaged(amount, this.lastDamageDir, this);

    if (this.health <= 0) {
      this.health = 0;
      this.die();
    }
  }

  heal(amount) {
    this.health = Math.min(this.maxHealth, this.health + amount);
  }
  addArmor(amount) {
    this.armor = Math.min(this.maxArmor, this.armor + amount);
  }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.velocity.set(0, 0, 0);
    if (this.inVehicle) this.game.vehicles.forceExit(this);
    this.game.onPlayerDeath();
  }

  respawn(x, z) {
    this.dead = false;
    this.health = this.maxHealth;
    this.armor = 0;
    this.roll = 0;
    this.pitch = 0;
    this.landDip = 0;
    this.crouching = false;
    this.height = STAND_H;
    this.teleport(x, z);
  }

  /** Slow out-of-combat regeneration keeps exploration forgiving. */
  updateRegen(dt) {
    if (this.dead) return;
    this.regenTimer = Math.max(0, this.regenTimer - dt);
    if (this.regenTimer <= 0 && this.health < this.maxHealth) {
      this.health = Math.min(this.maxHealth, this.health + dt * 3.5);
    }
  }
}

function approach(current, target, maxDelta) {
  const d = target - current;
  if (Math.abs(d) <= maxDelta) return target;
  return current + Math.sign(d) * maxDelta;
}
