// Instanced renderer for every car in the city: 6 draw calls for the lot.
import * as THREE from 'three';

export const VPARTS = ['body', 'cabin', 'wheel', 'light', 'bar'];
const COUNT_PER_VEHICLE = { body: 1, cabin: 1, wheel: 4, light: 4, bar: 2 };

export class VehicleRig {
  constructor() {
    this.root = new THREE.Object3D();
    this.body = new THREE.Object3D();
    this.cabin = new THREE.Object3D();
    this.root.add(this.body, this.cabin);

    this.wheels = [];
    this.wheelSpins = [];
    for (let i = 0; i < 4; i++) {
      const j = new THREE.Object3D();
      const spin = new THREE.Object3D();
      j.add(spin);
      this.root.add(j);
      this.wheels.push(j);
      this.wheelSpins.push(spin);
    }
    this.lights = [];
    for (let i = 0; i < 4; i++) {
      const l = new THREE.Object3D();
      this.root.add(l);
      this.lights.push(l);
    }
    this.bars = [];
    for (let i = 0; i < 2; i++) {
      const b = new THREE.Object3D();
      this.root.add(b);
      this.bars.push(b);
    }
  }

  /** Lay the rig out for a particular chassis size. */
  configure(spec) {
    const { length: L, width: W, height: H, wheelRadius: R } = spec;
    this.body.position.set(0, R + H * 0.5, 0);
    this.body.scale.set(W, H, L);

    this.cabin.position.set(0, R + H + spec.cabinH * 0.5 - 0.04, spec.cabinZ);
    this.cabin.scale.set(W * 0.86, spec.cabinH, spec.cabinL);

    const wb = spec.wheelbase / 2, tw = W / 2 - 0.05;
    const wp = [[-tw, -wb], [tw, -wb], [-tw, wb], [tw, wb]];
    for (let i = 0; i < 4; i++) {
      this.wheels[i].position.set(wp[i][0], R, wp[i][1]);
      this.wheelSpins[i].scale.set(R * 2, R * 2, R * 2);
    }
    // headlights (front = -Z), tail lights (back = +Z)
    this.lights[0].position.set(-W * 0.32, R + H * 0.62, -L / 2 - 0.02);
    this.lights[1].position.set(W * 0.32, R + H * 0.62, -L / 2 - 0.02);
    this.lights[2].position.set(-W * 0.34, R + H * 0.66, L / 2 + 0.02);
    this.lights[3].position.set(W * 0.34, R + H * 0.66, L / 2 + 0.02);
    for (const l of this.lights) l.scale.set(0.30, 0.16, 0.06);

    this.bars[0].position.set(-0.28, R + H + spec.cabinH + 0.06, spec.cabinZ - 0.1);
    this.bars[1].position.set(0.28, R + H + spec.cabinH + 0.06, spec.cabinZ - 0.1);
    for (const b of this.bars) b.scale.set(0.46, 0.14, 0.24);
  }

  update() { this.root.updateMatrixWorld(true); }
}

export class VehicleRenderer {
  constructor(scene, capacity = 44) {
    this.capacity = capacity;
    this.free = [];
    this.meshes = {};
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
    this._c = new THREE.Color();

    const unit = new THREE.BoxGeometry(1, 1, 1);
    const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.26, 10);
    wheelGeo.rotateZ(Math.PI / 2);

    const make = (name, geo, mat, count) => {
      const m = new THREE.InstancedMesh(geo, mat, capacity * count);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.castShadow = name !== 'light' && name !== 'bar';
      m.receiveShadow = name === 'body' || name === 'cabin';
      m.frustumCulled = false;
      m.name = 'veh:' + name;
      for (let i = 0; i < capacity * count; i++) {
        m.setMatrixAt(i, this._zero);
        m.setColorAt(i, this._c.set(0xffffff));
      }
      scene.add(m);
      this.meshes[name] = m;
    };

    make('body', unit, new THREE.MeshLambertMaterial({ color: 0xffffff }), 1);
    make('cabin', unit, new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.92 }), 1);
    make('wheel', wheelGeo, new THREE.MeshLambertMaterial({ color: 0x1a1c20 }), 4);
    make('light', unit, new THREE.MeshBasicMaterial({ color: 0xffffff }), 4);
    make('bar', unit, new THREE.MeshBasicMaterial({ color: 0xffffff }), 2);

    for (let i = capacity - 1; i >= 0; i--) this.free.push(i);
  }

  acquire() { return this.free.length ? this.free.pop() : -1; }

  release(index) {
    if (index < 0) return;
    for (const p of VPARTS) {
      const n = COUNT_PER_VEHICLE[p];
      for (let k = 0; k < n; k++) this.meshes[p].setMatrixAt(index * n + k, this._zero);
    }
    this.free.push(index);
  }

  write(index, rig, opts) {
    if (index < 0) return;
    this.meshes.body.setMatrixAt(index, rig.body.matrixWorld);
    this.meshes.cabin.setMatrixAt(index, rig.cabin.matrixWorld);
    for (let i = 0; i < 4; i++) {
      this.meshes.wheel.setMatrixAt(index * 4 + i, rig.wheelSpins[i].matrixWorld);
      this.meshes.light.setMatrixAt(index * 4 + i, opts.lightsOn ? rig.lights[i].matrixWorld : this._zero);
    }
    for (let i = 0; i < 2; i++) {
      this.meshes.bar.setMatrixAt(index * 2 + i, opts.hasBar ? rig.bars[i].matrixWorld : this._zero);
    }
  }

  setBodyColor(index, color) {
    this.meshes.body.setColorAt(index, this._c.set(color));
    this.meshes.cabin.setColorAt(index, this._c.set(color).multiplyScalar(0.45));
  }

  setLightColors(index, headColor, tailColor) {
    this.meshes.light.setColorAt(index * 4 + 0, this._c.set(headColor));
    this.meshes.light.setColorAt(index * 4 + 1, this._c.set(headColor));
    this.meshes.light.setColorAt(index * 4 + 2, this._c.set(tailColor));
    this.meshes.light.setColorAt(index * 4 + 3, this._c.set(tailColor));
  }

  setBarColors(index, c0, c1) {
    this.meshes.bar.setColorAt(index * 2 + 0, this._c.set(c0));
    this.meshes.bar.setColorAt(index * 2 + 1, this._c.set(c1));
  }

  flush() {
    for (const p of VPARTS) {
      const m = this.meshes[p];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }
}
