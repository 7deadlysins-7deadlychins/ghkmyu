// Batching helpers: everything static in the city goes through one of these so
// the whole world renders in a handful of draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Accumulates transformed geometries and merges them into one mesh per material. */
export class MeshBuilder {
  constructor() { this.groups = new Map(); }

  add(materialKey, material, geometry) {
    let g = this.groups.get(materialKey);
    if (!g) { g = { material, list: [] }; this.groups.set(materialKey, g); }
    g.list.push(geometry);
  }

  flush(scene, { castShadow = true, receiveShadow = true } = {}) {
    const meshes = [];
    for (const [key, g] of this.groups) {
      if (!g.list.length) continue;
      let merged;
      try {
        merged = mergeGeometries(g.list, false);
      } catch (e) {
        console.warn('[world] merge failed for', key, e.message);
        continue;
      }
      if (!merged) { console.warn('[world] merge returned null for', key); continue; }
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, g.material);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      mesh.matrixAutoUpdate = false;
      mesh.name = 'batch:' + key;
      scene.add(mesh);
      meshes.push(mesh);
      for (const geo of g.list) geo.dispose();
    }
    this.groups.clear();
    return meshes;
  }
}

/** Fixed-capacity InstancedMesh wrapper with per-instance colour. */
export class InstancedBatch {
  constructor(geometry, material, max, { castShadow = true, receiveShadow = true } = {}) {
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
    this.mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    this.mesh.castShadow = castShadow;
    this.mesh.receiveShadow = receiveShadow;
    this.mesh.frustumCulled = false;   // instances are spread across the map
    this.count = 0;
    this.max = max;
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._e = new THREE.Euler();
    this._c = new THREE.Color();
  }

  add(x, y, z, rotY = 0, sx = 1, sy = 1, sz = 1, color = null) {
    if (this.count >= this.max) return -1;
    this._e.set(0, rotY, 0);
    this._q.setFromEuler(this._e);
    this._p.set(x, y, z);
    this._s.set(sx, sy, sz);
    this._m.compose(this._p, this._q, this._s);
    const idx = this.count++;
    this.mesh.setMatrixAt(idx, this._m);
    if (color !== null) this.mesh.setColorAt(idx, this._c.set(color));
    return idx;
  }

  setColorAt(idx, color) {
    if (idx < 0 || idx >= this.count || !this.mesh.instanceColor) return;
    this.mesh.setColorAt(idx, this._c.set(color));
    this.mesh.instanceColor.needsUpdate = true;
  }

  finalize(scene) {
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (this.count > 0) scene.add(this.mesh);
    return this.mesh;
  }
}

/** Canvas-drawn shop sign so storefronts read at a glance. */
export function makeSignTexture(text, bg = '#12161f', fg = '#ffb347') {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 128;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = fg;
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, 496, 112);
  ctx.fillStyle = fg;
  ctx.font = 'bold 62px Bahnschrift, "Arial Narrow", Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text.slice(0, 18), 256, 70);
  const tex = new THREE.CanvasTexture(cv);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
