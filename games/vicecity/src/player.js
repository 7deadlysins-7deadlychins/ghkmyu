/**
 * player.js - On-foot player avatar.
 *
 * Builds the low-poly humanoid (Hawaiian shirt, shades, jeans) and drives
 * camera-relative walk/run movement with acceleration, friction, and
 * circle-vs-AABB building collision. Animates a simple leg/arm walk cycle and
 * exposes named body-part handles the AI Game Master can recolor.
 */
import * as THREE from "three";
import { clamp, damp, dampAngle, resolveCircleAabb } from "./utils.js";

const WALK = 5.0;
const RUN = 9.5;
const ACCEL = 28;
const FRICTION = 14;
const TURN_SPEED = 9; // body turn lerp lambda
const RADIUS = 0.45;

export class Player {
  constructor(scene) {
    this.scene = scene;
    this.position = new THREE.Vector3(0, 0, 0);
    this.velocity = new THREE.Vector3();
    this.heading = 0; // body yaw

    this.cameraYaw = 0;
    this.cameraPitch = -0.18;
    this.cameraDist = 6.5;

    this.health = 100;
    this.armor = 50;
    this.alive = true;

    // Run-time speed multipliers — mutated by the AI Game Master via
    // ActionInterpreter._do_set_player_speed.
    this.walkMult = 1;
    this.runMult = 1;

    this.group = this._buildMesh();
    scene.add(this.group);

    this._tmpVec = new THREE.Vector3();
  }

  _buildMesh() {
    const g = new THREE.Group();

    // Body (Hawaiian-shirt style - white with hot pink stripes)
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.7,
    });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.6, 4, 8), bodyMat);
    body.position.y = 1.05;
    body.castShadow = true;
    g.add(body);

    // Two pink stripes painted on as small slabs in front
    for (let i = 0; i < 2; i++) {
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.66, 0.07, 0.04),
        new THREE.MeshStandardMaterial({ color: 0xff3ea5, roughness: 0.6 })
      );
      stripe.position.set(0, 0.9 + i * 0.18, 0.31);
      g.add(stripe);
    }

    // Head
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 14, 12),
      new THREE.MeshStandardMaterial({ color: 0xf0c79a, roughness: 0.6 })
    );
    head.position.y = 1.75;
    head.castShadow = true;
    g.add(head);

    // Hair (dark)
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x191519, roughness: 0.5 })
    );
    hair.position.y = 1.80;
    g.add(hair);

    // Sunglasses (just a dark bar)
    const shades = new THREE.Mesh(
      new THREE.BoxGeometry(0.26, 0.06, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.4, roughness: 0.3 })
    );
    shades.position.set(0, 1.78, 0.2);
    g.add(shades);

    // Legs (jeans)
    const legMat = new THREE.MeshStandardMaterial({ color: 0x4a6fa3, roughness: 0.85 });
    const lLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.55, 4, 8), legMat);
    lLeg.position.set(-0.13, 0.35, 0);
    lLeg.castShadow = true;
    g.add(lLeg);
    const rLeg = lLeg.clone();
    rLeg.position.x = 0.13;
    g.add(rLeg);
    this.legs = [lLeg, rLeg];

    // Arms
    const armMat = bodyMat;
    const lArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.45, 4, 8), armMat);
    lArm.position.set(-0.45, 1.1, 0);
    lArm.castShadow = true;
    g.add(lArm);
    const rArm = lArm.clone();
    rArm.position.x = 0.45;
    g.add(rArm);
    this.arms = [lArm, rArm];

    // Named handles so the AI Game Master can recolor specific body parts.
    this.parts = {
      body,
      head,
      hair,
      shades,
      legs: this.legs,
      arms: this.arms,
    };

    this.totalHeight = 1.9;
    return g;
  }

  setHidden(hidden) {
    this.group.visible = !hidden;
  }

  /**
   * Update player movement.
   *  input: { axisX, axisZ, sprint, jump } in camera-relative space
   *  cameraYaw: yaw of camera (radians)
   */
  update(dt, input, cameraYaw, obstacles) {
    if (!this.alive || !this.group.visible) return;

    // Movement direction in world space based on cameraYaw
    const forward = new THREE.Vector3(-Math.sin(cameraYaw), 0, -Math.cos(cameraYaw));
    const right = new THREE.Vector3(forward.z, 0, -forward.x);

    const wishDir = new THREE.Vector3();
    wishDir.addScaledVector(forward, input.axisZ);
    wishDir.addScaledVector(right, input.axisX);
    const wishLen = wishDir.length();
    if (wishLen > 0.0001) wishDir.divideScalar(wishLen);
    const moving = wishLen > 0.05;

    const baseSpeed = input.sprint ? RUN * this.runMult : WALK * this.walkMult;
    const targetSpeed = baseSpeed * Math.min(wishLen, 1);

    if (moving) {
      // accelerate toward wishDir at targetSpeed
      const target = wishDir.multiplyScalar(targetSpeed);
      this.velocity.x = damp(this.velocity.x, target.x, ACCEL / 4, dt);
      this.velocity.z = damp(this.velocity.z, target.z, ACCEL / 4, dt);
      // face direction of movement
      const desiredHeading = Math.atan2(target.x, target.z);
      this.heading = dampAngle(this.heading, desiredHeading, TURN_SPEED, dt);
    } else {
      // friction
      this.velocity.x = damp(this.velocity.x, 0, FRICTION, dt);
      this.velocity.z = damp(this.velocity.z, 0, FRICTION, dt);
    }

    // Integrate
    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;

    // Collide vs obstacles
    for (const o of obstacles) {
      const r = resolveCircleAabb(
        this.position.x,
        this.position.z,
        RADIUS,
        o.x,
        o.z,
        o.hw,
        o.hd
      );
      if (r) {
        this.position.x = r.x;
        this.position.z = r.z;
        // zero velocity along the collision normal
        const vDotN = this.velocity.x * r.nx + this.velocity.z * r.nz;
        if (vDotN < 0) {
          this.velocity.x -= vDotN * r.nx;
          this.velocity.z -= vDotN * r.nz;
        }
      }
    }

    // Apply transform
    this.group.position.set(this.position.x, this.position.y, this.position.z);
    this.group.rotation.y = this.heading;

    // Tiny bobbing leg animation
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const t = performance.now() * 0.008 * (speed / WALK || 1);
    if (this.legs) {
      const swing = Math.min(speed / WALK, 1.4) * 0.6;
      this.legs[0].rotation.x = Math.sin(t) * swing;
      this.legs[1].rotation.x = -Math.sin(t) * swing;
      this.arms[0].rotation.x = -Math.sin(t) * swing * 0.7;
      this.arms[1].rotation.x = Math.sin(t) * swing * 0.7;
    }

    // Slight body bob
    this.group.position.y = Math.sin(t * 2) * 0.03 * (speed / WALK);
  }
}
