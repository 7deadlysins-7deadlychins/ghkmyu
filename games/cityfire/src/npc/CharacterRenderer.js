// All NPCs in the city are drawn with ~8 instanced meshes (one per body part).
// A single shared rig computes the limb transforms for each character in turn,
// so we keep full skeletal animation without paying a draw call per NPC.
import * as THREE from 'three';

export const PARTS = ['head', 'torso', 'hips', 'armL', 'armR', 'legL', 'legR', 'gun'];

const PART_GEO = {
  head: [0.27, 0.30, 0.26],
  torso: [0.46, 0.62, 0.27],
  hips: [0.40, 0.26, 0.26],
  armL: [0.145, 0.58, 0.16],
  armR: [0.145, 0.58, 0.16],
  legL: [0.19, 0.84, 0.21],
  legR: [0.19, 0.84, 0.21],
  gun: [0.09, 0.11, 0.42],
};

/** The shared skeleton used to evaluate every character's pose. */
export class Rig {
  constructor() {
    this.root = new THREE.Object3D();
    this.joints = {};
    this.visuals = {};

    const mk = (name, parent, jx, jy, jz, vx, vy, vz) => {
      const joint = new THREE.Object3D();
      joint.position.set(jx, jy, jz);
      parent.add(joint);
      const visual = new THREE.Object3D();
      visual.position.set(vx, vy, vz);
      joint.add(visual);
      this.joints[name] = joint;
      this.visuals[name] = visual;
      return joint;
    };

    const hips = mk('hips', this.root, 0, 0.92, 0, 0, 0, 0);
    mk('legL', hips, -0.115, -0.02, 0, 0, -0.42, 0);
    mk('legR', hips, 0.115, -0.02, 0, 0, -0.42, 0);
    const torso = mk('torso', hips, 0, 0.10, 0, 0, 0.31, 0);
    mk('head', torso, 0, 0.68, 0, 0, 0.15, 0);
    mk('armL', torso, -0.30, 0.55, 0, 0, -0.29, 0);
    mk('armR', torso, 0.30, 0.55, 0, 0, -0.29, 0);
    // The gun rides at the end of the right arm.
    const gunJoint = new THREE.Object3D();
    gunJoint.position.set(0, -0.30, -0.16);
    this.joints.armR.add(gunJoint);
    const gunVis = new THREE.Object3D();
    gunJoint.add(gunVis);
    this.joints.gun = gunJoint;
    this.visuals.gun = gunVis;
  }

  update() { this.root.updateMatrixWorld(true); }
}

export class CharacterRenderer {
  constructor(scene, capacity = 96) {
    this.capacity = capacity;
    this.meshes = {};
    this.free = [];
    this._m = new THREE.Matrix4();
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
    this._c = new THREE.Color();

    const mat = () => new THREE.MeshLambertMaterial({ color: 0xffffff });
    for (const p of PARTS) {
      const [w, h, d] = PART_GEO[p];
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(w, h, d), mat(), capacity);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.name = 'npc:' + p;
      for (let i = 0; i < capacity; i++) {
        mesh.setMatrixAt(i, this._zero);
        mesh.setColorAt(i, this._c.set(0xffffff));
      }
      scene.add(mesh);
      this.meshes[p] = mesh;
    }
    for (let i = capacity - 1; i >= 0; i--) this.free.push(i);
  }

  acquire() { return this.free.length ? this.free.pop() : -1; }

  release(index) {
    if (index < 0) return;
    for (const p of PARTS) this.meshes[p].setMatrixAt(index, this._zero);
    this.free.push(index);
  }

  /** Copy the shared rig's current pose into instance `index`. */
  write(index, rig, hasGun) {
    if (index < 0) return;
    for (const p of PARTS) {
      if (p === 'gun' && !hasGun) {
        this.meshes[p].setMatrixAt(index, this._zero);
        continue;
      }
      this.meshes[p].setMatrixAt(index, rig.visuals[p].matrixWorld);
    }
  }

  setColors(index, colors) {
    if (index < 0) return;
    for (const p of PARTS) {
      const c = colors[p] ?? 0xffffff;
      this.meshes[p].setColorAt(index, this._c.set(c));
    }
  }

  flush() {
    for (const p of PARTS) {
      const m = this.meshes[p];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }
}
