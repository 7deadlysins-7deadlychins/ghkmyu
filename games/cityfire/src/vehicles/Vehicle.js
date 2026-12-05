// Arcade car physics. Not a simulation - it's tuned to feel controllable at
// speed and to survive being driven into a wall at 100 km/h.
import * as THREE from 'three';
import { clamp, lerp, damp, rand, chance, TAU, angleDelta } from '../core/Utils.js';

export const VEHICLE_TYPES = {
  sedan: {
    name: 'Sedan', length: 4.5, width: 1.92, height: 0.72, cabinH: 0.62, cabinL: 2.2, cabinZ: 0.15,
    wheelbase: 2.7, wheelRadius: 0.34, mass: 1,
    maxSpeed: 31, reverseSpeed: 9, power: 12, brake: 22, grip: 6.0, turn: 1.9, handling: 1,
    health: 300, colors: [0xb8bcc0, 0x2b3a52, 0x8a2b2b, 0x2b5a3a, 0x1c1e22, 0xd8d4c8, 0x6a6f78, 0xa8762b],
  },
  sports: {
    name: 'Sports', length: 4.3, width: 1.98, height: 0.58, cabinH: 0.5, cabinL: 1.9, cabinZ: 0.3,
    wheelbase: 2.6, wheelRadius: 0.33, mass: 0.9,
    maxSpeed: 45, reverseSpeed: 10, power: 20, brake: 26, grip: 7.4, turn: 2.15, handling: 1.15,
    health: 250, colors: [0xd8342b, 0xf0c020, 0x1e1e22, 0x2b6fd8, 0xe8e8ec, 0x2fa86a],
  },
  van: {
    name: 'Van', length: 5.3, width: 2.1, height: 1.15, cabinH: 0.75, cabinL: 1.5, cabinZ: -0.9,
    wheelbase: 3.1, wheelRadius: 0.38, mass: 1.35,
    maxSpeed: 25, reverseSpeed: 8, power: 8.5, brake: 18, grip: 5.0, turn: 1.55, handling: 0.85,
    health: 420, colors: [0xe0e0dc, 0x50607a, 0x7a5a3a, 0x3a5a4a],
  },
  pickup: {
    name: 'Pickup', length: 5.0, width: 2.05, height: 0.86, cabinH: 0.68, cabinL: 1.5, cabinZ: -0.55,
    wheelbase: 3.0, wheelRadius: 0.40, mass: 1.2,
    maxSpeed: 28, reverseSpeed: 9, power: 10.5, brake: 20, grip: 5.4, turn: 1.7, handling: 0.9,
    health: 380, colors: [0x2b4a6a, 0x6a2b2b, 0x8a8a80, 0x3a3a3a, 0xa8683a],
  },
  police: {
    name: 'Police Cruiser', length: 4.7, width: 1.96, height: 0.74, cabinH: 0.62, cabinL: 2.2, cabinZ: 0.15,
    wheelbase: 2.8, wheelRadius: 0.35, mass: 1.05,
    maxSpeed: 38, reverseSpeed: 10, power: 16, brake: 25, grip: 6.8, turn: 2.0, handling: 1.1,
    health: 360, colors: [0xf0f0f4], isPolice: true,
  },
};

export class Vehicle {
  constructor(game, typeId = 'sedan') {
    this.game = game;
    this.typeId = typeId;
    this.spec = VEHICLE_TYPES[typeId] || VEHICLE_TYPES.sedan;

    this.position = new THREE.Vector3();
    this.heading = 0;                 // yaw; forward is (-sin, 0, -cos)
    this.speed = 0;                   // along heading, m/s
    this.lateral = 0;                 // sideways slip velocity
    this.yawRate = 0;
    this.wheelSpin = 0;
    this.steerAngle = 0;

    this.throttle = 0;
    this.steer = 0;
    this.handbrake = false;

    this.health = this.spec.health;
    this.maxHealth = this.spec.health;
    this.destroyed = false;
    this.burning = false;
    this.smokeTimer = 0;

    this.driver = null;               // 'player' | Police instance | null
    this.occupants = [];
    this.isPlayerVehicle = false;
    this.mode = 'parked';             // parked | traffic | police | player
    this.renderIndex = -1;
    this.color = 0xffffff;
    this.stuckTimer = 0;
    this.lastCrashAt = -99;
    this.hornAt = -99;
    this.owned = false;               // true once the player has driven it

    // traffic AI
    this.node = null;
    this.nextNode = null;
    this.axis = 0;
    this.waitTimer = 0;
    this.aiTarget = new THREE.Vector3();

    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._front = new THREE.Vector3();
    this._rear = new THREE.Vector3();
  }

  // Local -Z is the nose of the car; local +X is its right-hand side.
  get forward() { return this._fwd.set(-Math.sin(this.heading), 0, -Math.cos(this.heading)); }
  get right() { return this._right.set(Math.cos(this.heading), 0, -Math.sin(this.heading)); }

  /** World offset -> car-local coordinates. */
  toLocal(dx, dz, out = { x: 0, z: 0 }) {
    const ch = Math.cos(this.heading), sh = Math.sin(this.heading);
    out.x = dx * ch - dz * sh;
    out.z = dx * sh + dz * ch;
    return out;
  }
  /** Car-local coordinates -> world offset. */
  toWorld(lx, lz, out = { x: 0, z: 0 }) {
    const ch = Math.cos(this.heading), sh = Math.sin(this.heading);
    out.x = lx * ch + lz * sh;
    out.z = -lx * sh + lz * ch;
    return out;
  }
  get speedKmh() { return Math.abs(this.speed) * 3.6; }
  get isPolice() { return !!this.spec.isPolice; }

  spawn(x, z, heading = 0) {
    const gy = this.game.world.collision.groundHeightAt(x, z);
    this.position.set(x, gy, z);
    this.heading = heading;
    this.speed = 0;
    this.lateral = 0;
    this.health = this.maxHealth;
    this.destroyed = false;
    this.burning = false;
  }

  setInput(throttle, steer, handbrake) {
    this.throttle = clamp(throttle, -1, 1);
    this.steer = clamp(steer, -1, 1);
    this.handbrake = !!handbrake;
  }

  // ================================================================= physics
  update(dt) {
    if (this.destroyed) {
      this.speed = damp(this.speed, 0, 4, dt);
      this._integrate(dt);
      return;
    }
    const s = this.spec;

    // ---- engine ----------------------------------------------------------
    const speedFrac = Math.abs(this.speed) / s.maxSpeed;
    if (this.throttle > 0) {
      if (this.speed < -0.4) {
        this.speed += s.brake * this.throttle * dt;         // braking out of reverse
      } else {
        this.speed += s.power * this.throttle * (1 - speedFrac * 0.82) * dt;
      }
    } else if (this.throttle < 0) {
      if (this.speed > 0.4) {
        this.speed += s.brake * this.throttle * dt;         // brakes
      } else {
        this.speed += s.power * 0.55 * this.throttle * dt;  // reverse
        this.speed = Math.max(this.speed, -s.reverseSpeed);
      }
    } else {
      // engine braking + rolling resistance
      this.speed = damp(this.speed, 0, 1.2, dt);
    }
    this.speed = clamp(this.speed, -s.reverseSpeed, s.maxSpeed);
    if (this.handbrake) this.speed = damp(this.speed, 0, 4.5, dt);

    // ---- steering --------------------------------------------------------
    const speedSteer = clamp(Math.abs(this.speed) / 7, 0, 1) * lerp(1, 0.45, clamp(speedFrac, 0, 1));
    const targetSteer = this.steer * s.turn * speedSteer;
    this.steerAngle = damp(this.steerAngle, this.steer * 0.5, 12, dt);
    const dir = this.speed >= 0 ? 1 : -1;
    this.yawRate = damp(this.yawRate, targetSteer * dir, 9, dt);
    this.heading += this.yawRate * dt;

    // ---- lateral grip / drift -------------------------------------------
    // A little of the turn is converted to sideways slip, then scrubbed off.
    // Turning left (+yawRate) throws the body out to the right.
    this.lateral += this.yawRate * this.speed * 0.30 * dt;
    const grip = this.handbrake ? s.grip * 0.18 : s.grip;
    this.lateral = damp(this.lateral, 0, grip, dt);
    this.lateral = clamp(this.lateral, -12, 12);

    if (Math.abs(this.lateral) > 3.2 && chance(dt * 6)) {
      this.game.audio.skid(this.position, clamp(Math.abs(this.lateral) / 8, 0, 1));
      this.game.effects.smoke(
        this._front.copy(this.position).addScaledVector(this.forward, -this.spec.length * 0.4).setY(this.position.y + 0.12),
        1, 0x9a9a96
      );
    }

    this._integrate(dt);

    // ---- damage smoke -----------------------------------------------------
    const hp = this.health / this.maxHealth;
    if (hp < 0.45) {
      this.smokeTimer -= dt;
      if (this.smokeTimer <= 0) {
        this.smokeTimer = hp < 0.2 ? 0.09 : 0.28;
        const p = this._front.copy(this.position)
          .addScaledVector(this.forward, this.spec.length * 0.42)
          .setY(this.position.y + this.spec.height + 0.3);
        this.game.effects.smoke(p, 1, hp < 0.2 ? 0x2a2a2a : 0x767676);
      }
      if (hp <= 0 && !this.destroyed) this.explode();
    }
    this.wheelSpin += this.speed * dt / this.spec.wheelRadius;
  }

  /** Move, then resolve the chassis against the world at two points. */
  _integrate(dt) {
    const fwd = this.forward, right = this.right;
    const vx = fwd.x * this.speed + right.x * this.lateral;
    const vz = fwd.z * this.speed + right.z * this.lateral;

    this.position.x += vx * dt;
    this.position.z += vz * dt;

    const col = this.game.world.collision;
    const half = this.spec.length * 0.32;
    const radius = this.spec.width * 0.52;

    const f = this._front.set(this.position.x + fwd.x * half, this.position.y, this.position.z + fwd.z * half);
    const r = this._rear.set(this.position.x - fwd.x * half, this.position.y, this.position.z - fwd.z * half);

    const fBefore = { x: f.x, z: f.z }, rBefore = { x: r.x, z: r.z };
    const gf = col.resolveActor(f, radius, 1.4, 0.28);
    const gr = col.resolveActor(r, radius, 1.4, 0.28);

    const pushF = Math.hypot(f.x - fBefore.x, f.z - fBefore.z);
    const pushR = Math.hypot(r.x - rBefore.x, r.z - rBefore.z);
    const push = pushF + pushR;

    if (push > 0.001) {
      // Recompose position/heading from the two corrected axle points.
      this.position.x = (f.x + r.x) / 2;
      this.position.z = (f.z + r.z) / 2;
      const nh = Math.atan2(-(f.x - r.x), -(f.z - r.z));
      this.heading = nh;

      const impact = push / Math.max(dt, 1e-4);
      if (impact > 6 && Math.abs(this.speed) > 3) {
        this._onCrash(clamp(Math.abs(this.speed) / 18, 0.1, 1.6));
      }
      this.speed *= clamp(1 - push * 2.2, 0.05, 0.98);
      this.lateral *= 0.4;
      this.yawRate *= 0.5;
      this.stuckTimer += dt;
    } else {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt);
    }

    // ---- ride height ------------------------------------------------------
    const gy = Math.max(gf.groundY, gr.groundY);
    this.position.y = damp(this.position.y, gy, 11, dt);
  }

  _onCrash(strength) {
    const now = this.game.elapsed;
    if (now - this.lastCrashAt < 0.35) return;
    this.lastCrashAt = now;
    this.game.audio.crash(this.position, strength);
    this.takeDamage(strength * 34, this.position);
    this.game.effects.smoke(this.position.clone().setY(this.position.y + 0.6), 2, 0x8a8a8a);
    this.game.npcs?.reportNoise(this.position, 32, 'crash');
    if (this.isPlayerVehicle) {
      this.game.player.addShake(clamp(strength * 0.5, 0, 0.8));
      if (strength > 0.8) this.game.player.takeDamage(strength * 7, null, 'crash');
    }
  }

  // ================================================================== damage
  takeDamage(amount, point) {
    if (this.destroyed) return;
    this.health -= amount;
    if (this.health <= 0) {
      this.health = 0;
      this.explode();
    }
  }

  explode() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.burning = true;
    this.speed *= 0.2;
    const p = this.position.clone();
    p.y += 0.7;
    this.game.effects.explosion(p, 6.5);
    this.game.npcs?.reportNoise(this.position, 90, 'explosion');
    // Everyone inside dies with it.
    for (const occ of [...this.occupants]) {
      if (occ === 'player') {
        this.game.vehicles.exitVehicle(this.game.player, true);
        this.game.player.takeDamage(70, this.position, 'explosion');
      } else if (occ && !occ.dead) {
        occ.takeDamage(500, null, 'torso', 'explosion');
      }
    }
    this.occupants.length = 0;
    this.game.wanted?.onVehicleDestroyed(this);
  }

  // =============================================================== rendering
  applyRig(rig) {
    rig.configure(this.spec);
    rig.root.position.copy(this.position);
    rig.root.rotation.set(0, this.heading, 0);
    // Body leans under acceleration and cornering.
    rig.body.rotation.set(
      clamp(-this.throttle * 0.02 + (this.destroyed ? 0.06 : 0), -0.05, 0.05),
      0,
      clamp(this.yawRate * 0.09, -0.09, 0.09)
    );
    rig.cabin.rotation.copy(rig.body.rotation);
    for (let i = 0; i < 4; i++) {
      rig.wheels[i].rotation.y = i < 2 ? this.steerAngle : 0;
      rig.wheelSpins[i].rotation.x = this.wheelSpin;
    }
    rig.update();
  }
}
