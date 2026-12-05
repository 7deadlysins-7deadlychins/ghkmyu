import * as THREE from 'three';
import { Materials } from '../assets/materials';

// Builds distinct, original sports-car silhouettes from primitives. Each style
// is a recognisable archetype (low wedge, long hood, etc.) without copying any
// trademarked model. Returns a Group centred on the chassis origin.

export type CarStyle = 'lambo' | 'ferrari' | 'porsche' | 'muscle' | 'police';

export interface CarStyleDef {
  style: CarStyle;
  bodyColor: number;
  accent: number;
  length: number;   // along Z
  width: number;    // along X
  height: number;   // body height
  cabinPos: number; // z offset of cabin
  cabinScale: number;
  spoiler: boolean;
  hoodScoop: boolean;
}

export const CAR_STYLES: CarStyleDef[] = [
  { style: 'lambo',   bodyColor: 0xffd400, accent: 0x111111, length: 4.0, width: 1.9, height: 0.55, cabinPos: -0.2, cabinScale: 0.9, spoiler: true,  hoodScoop: false },
  { style: 'ferrari', bodyColor: 0xc8102e, accent: 0xf5f5f5, length: 4.2, width: 1.85, height: 0.6, cabinPos: 0.1,  cabinScale: 1.0, spoiler: false, hoodScoop: false },
  { style: 'porsche', bodyColor: 0x1f6feb, accent: 0x111111, length: 4.1, width: 1.8, height: 0.58, cabinPos: 0.0,  cabinScale: 0.95, spoiler: false, hoodScoop: true },
  { style: 'muscle',  bodyColor: 0x2f9e44, accent: 0x111111, length: 4.4, width: 2.0, height: 0.7, cabinPos: 0.3,  cabinScale: 1.05, spoiler: true,  hoodScoop: true },
  { style: 'police',  bodyColor: 0x1e3a8a, accent: 0xffffff, length: 4.2, width: 1.9, height: 0.62, cabinPos: 0.0,  cabinScale: 1.0, spoiler: false, hoodScoop: false }
];

export function buildCarMesh(def: CarStyleDef): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: def.bodyColor, roughness: 0.35, metalness: 0.6 });
  const accentMat = new THREE.MeshStandardMaterial({ color: def.accent, roughness: 0.5, metalness: 0.3 });
  const glassMat = Materials.carWindow;

  const L = def.length, W = def.width, H = def.height;

  // Lower body (wedge): use a box, then taper the front with a scaled box.
  const lower = new THREE.Mesh(new THREE.BoxGeometry(W, H * 0.7, L), bodyMat);
  lower.position.y = H * 0.35;
  lower.castShadow = true;
  g.add(lower);

  // Front wedge (lower, pointed nose)
  const nose = new THREE.Mesh(new THREE.BoxGeometry(W * 0.85, H * 0.4, L * 0.35), bodyMat);
  nose.position.set(0, H * 0.2, -L * 0.42);
  nose.castShadow = true;
  g.add(nose);

  // Rear (slightly taller)
  const rear = new THREE.Mesh(new THREE.BoxGeometry(W, H * 0.8, L * 0.25), bodyMat);
  rear.position.set(0, H * 0.4, L * 0.42);
  rear.castShadow = true;
  g.add(rear);

  // Cabin / greenhouse
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(W * 0.8, H * 0.7, L * 0.45 * def.cabinScale), glassMat);
  cabin.position.set(0, H * 0.85, def.cabinPos);
  cabin.castShadow = true;
  g.add(cabin);

  // Roof accent strip
  const roof = new THREE.Mesh(new THREE.BoxGeometry(W * 0.5, H * 0.12, L * 0.3 * def.cabinScale), accentMat);
  roof.position.set(0, H * 1.15, def.cabinPos);
  g.add(roof);

  // Headlights (front, -Z)
  for (const sx of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.12, 0.1), Materials.lampLight);
    hl.position.set(sx * W * 0.3, H * 0.4, -L * 0.58);
    g.add(hl);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.12, 0.1), accentMat);
    tl.position.set(sx * W * 0.3, H * 0.45, L * 0.55);
    g.add(tl);
  }

  // Hood scoop
  if (def.hoodScoop) {
    const scoop = new THREE.Mesh(new THREE.BoxGeometry(W * 0.4, H * 0.15, L * 0.18), accentMat);
    scoop.position.set(0, H * 0.75, -L * 0.2);
    g.add(scoop);
  }

  // Rear spoiler
  if (def.spoiler) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(W * 1.05, 0.06, 0.4), accentMat);
    wing.position.set(0, H * 1.1, L * 0.52);
    g.add(wing);
    for (const sx of [-1, 1]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.3, 0.08), accentMat);
      strut.position.set(sx * W * 0.4, H * 0.95, L * 0.52);
      g.add(strut);
    }
  }

  // Police light bar
  if (def.style === 'police') {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(W * 0.6, 0.18, 0.5), Materials.lampLight);
    bar.position.set(0, H * 1.25, def.cabinPos);
    g.add(bar);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.12, H * 0.9, L * 0.9), Materials.policeStripe);
    stripe.position.set(0, H * 0.5, 0);
    g.add(stripe);
  }

  // Wheels (4)
  const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.32, 16);
  const wx = W / 2 + 0.02;
  const wz = L * 0.32;
  for (const [sx, sz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]] as const) {
    const w = new THREE.Mesh(wheelGeo, Materials.wheel);
    w.rotation.z = Math.PI / 2;
    w.position.set(sx * wx, 0.42, sz * wz);
    w.castShadow = true;
    g.add(w);
  }

  return g;
}
