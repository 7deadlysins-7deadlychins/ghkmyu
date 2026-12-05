import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Materials, buildingMaterial } from '../assets/materials';
import { generateCity, CityData } from './CityGenerator';

// Builds the static world: ground, roads, sidewalks, buildings (with colliders),
// street lamps, and a hospital. Also exposes spawn points + road network for AI.

export class World {
  group = new THREE.Group();
  data: CityData;
  hospitalPos = new THREE.Vector3();
  spawnPoint = new THREE.Vector3(0, 2, 20);

  constructor(private physics: RAPIER.World) {
    this.data = generateCity();
    this.build();
  }

  private addStaticBox(
    x: number, y: number, z: number,
    w: number, h: number, d: number,
    material: THREE.Material
  ) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);

    const body = this.physics.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z)
    );
    const col = RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2);
    this.physics.createCollider(col, body);
    return mesh;
  }

  /** Decorative emissive windows on the 4 faces of a building. */
  private addWindows(x: number, z: number, w: number, h: number, d: number) {
    const winMat = Materials.buildingWindow;
    const cols = Math.max(2, Math.floor(w / 3));
    const rows = Math.max(3, Math.floor(h / 3));
    const cw = (w * 0.8) / cols;
    const ch = (h * 0.8) / rows;
    const faces: Array<{ nx: number; nz: number; along: 'x' | 'z'; fixed: number }> = [
      { nx: 0, nz: 1, along: 'x', fixed: d / 2 + 0.05 },
      { nx: 0, nz: -1, along: 'x', fixed: -d / 2 - 0.05 },
      { nx: 1, nz: 0, along: 'z', fixed: w / 2 + 0.05 },
      { nx: -1, nz: 0, along: 'z', fixed: -w / 2 - 0.05 }
    ];
    for (const f of faces) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (Math.random() < 0.35) continue; // some windows dark
          const geo = new THREE.PlaneGeometry(cw * 0.7, ch * 0.7);
          const m = new THREE.Mesh(geo, winMat);
          const yy = (r + 0.5) * (h / rows);
          if (f.along === 'x') {
            const xx = (c + 0.5) * (w / cols) - w / 2;
            m.position.set(x + xx, yy, z + f.fixed);
            m.rotation.y = f.nz > 0 ? 0 : Math.PI;
          } else {
            const zz = (c + 0.5) * (d / cols) - d / 2;
            m.position.set(x + f.fixed, yy, z + zz);
            m.rotation.y = f.nx > 0 ? Math.PI / 2 : -Math.PI / 2;
          }
          this.group.add(m);
        }
      }
    }
  }

  private build() {
    const { size, roads, buildings } = this.data;

    // Ground plane (grass)
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(size * 2 + 200, size * 2 + 200),
      Materials.ground
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.group.add(ground);

    const groundBody = this.physics.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0)
    );
    this.physics.createCollider(
      RAPIER.ColliderDesc.cuboid(size + 100, 0.5, size + 100),
      groundBody
    );

    // Roads (flat dark strips slightly above ground)
    for (const r of roads) {
      const w = r.horizontal ? r.length : 10;
      const d = r.horizontal ? 10 : r.length;
      const road = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), Materials.road);
      road.position.set(r.x, 0.02, r.z);
      road.receiveShadow = true;
      this.group.add(road);
    }

    // Buildings
    for (const b of buildings) {
      const mat = buildingMaterial(b.variant);
      this.addStaticBox(b.x, b.h / 2, b.z, b.w, b.h, b.d, mat);
      // glass cap
      this.addStaticBox(b.x, b.h + 0.5, b.z, b.w * 0.9, 1, b.d * 0.9, Materials.buildingGlass);
      // lit windows for a real-city look
      this.addWindows(b.x, b.z, b.w, b.h, b.d);
    }

    // Street lamps at intersections (decorative + a little light)
    for (let i = 0; i < this.data.intersections.length; i += 3) {
      const p = this.data.intersections[i];
      this.addLamp(p.x + 6, p.z + 6);
    }

    // Hospital near spawn
    this.hospitalPos.set(-size + 30, 0, -size + 30);
    this.buildHospital(this.hospitalPos.x, this.hospitalPos.z);
  }

  private addLamp(x: number, z: number) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 6, 6), Materials.lamp);
    pole.position.set(x, 3, z);
    this.group.add(pole);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 8), Materials.lampLight);
    bulb.position.set(x, 6, z);
    this.group.add(bulb);
    const light = new THREE.PointLight(0xfff2b0, 8, 18, 2);
    light.position.set(x, 6, z);
    this.group.add(light);
  }

  private buildHospital(x: number, z: number) {
    this.addStaticBox(x, 4, z, 24, 8, 24, Materials.hospital);
    // red cross
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(6, 2, 0.5), Materials.hospitalCross);
    c1.position.set(x, 6, z + 12.1);
    this.group.add(c1);
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(2, 6, 0.5), Materials.hospitalCross);
    c2.position.set(x, 6, z + 12.1);
    this.group.add(c2);
  }

  /** Nearest point on the road network (used by traffic AI as waypoints). */
  get intersections() { return this.data.intersections; }
  get worldSize() { return this.data.size; }
}
