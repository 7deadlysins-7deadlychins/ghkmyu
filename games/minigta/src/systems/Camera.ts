import * as THREE from 'three';

// Third-person follow camera. Orbits around a target using mouse delta and
// keeps a fixed offset distance, with simple collision-free smoothing.

export class FollowCamera {
  camera: THREE.PerspectiveCamera;
  private yaw = Math.PI;      // horizontal angle
  private pitch = 0.25;       // vertical angle
  private distance = 7;
  private target = new THREE.Vector3();
  private currentPos = new THREE.Vector3();
  private sensitivity = 0.0025;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(70, aspect, 0.1, 1000);
    this.camera.position.set(0, 5, 10);
  }

  addMouseDelta(dx: number, dy: number) {
    this.yaw -= dx * this.sensitivity;
    this.pitch -= dy * this.sensitivity;
    // clamp pitch so we don't flip under the ground
    this.pitch = Math.max(-0.2, Math.min(1.2, this.pitch));
  }

  /** Forward direction on the XZ plane (where the player should move "forward"). */
  getYaw(): number { return this.yaw; }

  /** Unit forward vector (horizontal) — the direction the camera looks. */
  getForward(out: THREE.Vector3): THREE.Vector3 {
    out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    return out.normalize();
  }

  /** Unit right vector (horizontal) — the camera's screen-right. */
  getRight(out: THREE.Vector3): THREE.Vector3 {
    out.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    return out.normalize();
  }

  update(targetPos: THREE.Vector3, dt: number) {
    this.target.copy(targetPos);
    this.target.y += 1.4; // look at upper body

    const horiz = Math.cos(this.pitch) * this.distance;
    const offset = new THREE.Vector3(
      Math.sin(this.yaw) * horiz,
      Math.sin(this.pitch) * this.distance + 1.0,
      Math.cos(this.yaw) * horiz
    );

    const desired = this.target.clone().add(offset);
    // smooth follow
    const lerp = 1 - Math.pow(0.001, dt);
    this.currentPos.lerp(desired, lerp);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.target);
  }

  setAspect(aspect: number) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Direction from camera through screen centre (for shooting). */
  getAimDirection(out: THREE.Vector3): THREE.Vector3 {
    this.camera.getWorldDirection(out);
    return out.normalize();
  }
}
