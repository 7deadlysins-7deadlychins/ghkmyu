import * as THREE from 'three';
import { Materials, pedMaterial } from '../assets/materials';

// Builds a stylised-but-humanoid character out of primitives: head, torso,
// arms and legs with pivots so we can animate a walk cycle. Original shapes
// only (no copyrighted models).

export interface HumanoidOptions {
  skin?: number;
  shirt?: number;
  pants?: number;
  hair?: number;
}

export class Humanoid {
  group = new THREE.Group();
  private leftLeg: THREE.Group;
  private rightLeg: THREE.Group;
  private leftArm: THREE.Group;
  private rightArm: THREE.Group;
  private walkPhase = 0;

  constructor(opts: HumanoidOptions = {}) {
    const skin = new THREE.MeshStandardMaterial({ color: opts.skin ?? 0xf0c090, roughness: 0.8 });
    const shirt = new THREE.MeshStandardMaterial({ color: opts.shirt ?? 0x2b6cb0, roughness: 0.7 });
    const pants = new THREE.MeshStandardMaterial({ color: opts.pants ?? 0x1a202c, roughness: 0.8 });
    const hair = new THREE.MeshStandardMaterial({ color: opts.hair ?? 0x2a1a0a, roughness: 0.9 });

    // Torso
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.5, 6, 10), shirt);
    torso.position.y = 1.05;
    torso.castShadow = true;
    this.group.add(torso);

    // Hips
    const hips = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.18, 0.22), pants);
    hips.position.y = 0.78;
    hips.castShadow = true;
    this.group.add(hips);

    // Head + neck + hair
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 16), skin);
    head.position.y = 1.5;
    head.castShadow = true;
    this.group.add(head);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.1, 8), skin);
    neck.position.y = 1.38;
    this.group.add(neck);
    const hairMesh = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 16, 0, Math.PI * 2, 0, Math.PI / 1.7), hair);
    hairMesh.position.y = 1.52;
    this.group.add(hairMesh);

    // Arms (pivot at shoulder)
    this.leftArm = this.makeLimb(skin, shirt, 0.08, 0.5, -0.32);
    this.rightArm = this.makeLimb(skin, shirt, 0.08, 0.5, 0.32);
    this.leftArm.position.set(-0.32, 1.3, 0);
    this.rightArm.position.set(0.32, 1.3, 0);
    this.group.add(this.leftArm, this.rightArm);

    // Legs (pivot at hip)
    this.leftLeg = this.makeLimb(skin, pants, 0.1, 0.6, -0.1);
    this.rightLeg = this.makeLimb(skin, pants, 0.1, 0.6, 0.1);
    this.leftLeg.position.set(-0.1, 0.78, 0);
    this.rightLeg.position.set(0.1, 0.78, 0);
    this.group.add(this.leftLeg, this.rightLeg);
  }

  private makeLimb(skin: THREE.Material, cloth: THREE.Material, radius: number, length: number, x: number): THREE.Group {
    const g = new THREE.Group();
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length * 0.6, 4, 8), cloth);
    upper.position.y = -length * 0.5;
    upper.castShadow = true;
    const hand = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.9, 8, 8), skin);
    hand.position.y = -length;
    g.add(upper, hand);
    return g;
  }

  /** Animate a walk cycle. speed01 = 0 (idle) .. 1 (running). */
  animateWalk(dt: number, speed01: number) {
    if (speed01 <= 0.01) {
      // ease back to neutral
      this.walkPhase *= 0.9;
      const e = Math.sin(this.walkPhase) * 0.05;
      this.leftLeg.rotation.x = e;
      this.rightLeg.rotation.x = -e;
      this.leftArm.rotation.x = -e;
      this.rightArm.rotation.x = e;
      return;
    }
    this.walkPhase += dt * (6 + speed01 * 8);
    const swing = 0.5 + speed01 * 0.4;
    const s = Math.sin(this.walkPhase) * swing;
    this.leftLeg.rotation.x = s;
    this.rightLeg.rotation.x = -s;
    this.leftArm.rotation.x = -s * 0.8;
    this.rightArm.rotation.x = s * 0.8;
  }

  setColor(shirt: number, pants: number) {
    // re-tint by traversing
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const m = o.material as THREE.MeshStandardMaterial;
        if (m.color.getHex() === 0x2b6cb0) m.color.setHex(shirt);
        else if (m.color.getHex() === 0x1a202c) m.color.setHex(pants);
      }
    });
  }
}

export function randomHumanoidColors(variant: number) {
  const shirts = [0x2b6cb0, 0xc53030, 0x2f855a, 0x6b46c1, 0xb7791f, 0x319795];
  const pants = [0x1a202c, 0x2d3748, 0x4a5568, 0x742a2a, 0x553c9a];
  return { shirt: shirts[variant % shirts.length], pants: pants[variant % pants.length] };
}
