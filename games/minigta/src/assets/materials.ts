import * as THREE from 'three';

// Shared, original low-poly materials. No external textures — just flat colours
// so the whole game is self-contained and copyright-safe.

function mat(color: number, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.05, ...opts });
}

export const Materials = {
  road: mat(0x2b2f36, { roughness: 0.95 }),
  sidewalk: mat(0x4a4f57),
  ground: mat(0x3a5a40, { roughness: 1 }),
  building: [
    mat(0x6b7280), mat(0x8b7d6b), mat(0x556070), mat(0x7a6f8b), mat(0x6d7b5a)
  ],
  buildingGlass: mat(0x2a3b4d, { metalness: 0.4, roughness: 0.3 }),
  buildingWindow: mat(0xffe9a8, { emissive: 0xffd166, emissiveIntensity: 0.9, roughness: 0.4 }),
  player: mat(0xffcf6b),
  playerHead: mat(0xf0c090),
  carBody: [mat(0xd64545), mat(0x3b82f6), mat(0x22c55e), mat(0xf59e0b), mat(0x8b5cf6), mat(0xe5e7eb)],
  carWindow: mat(0x1f2937, { metalness: 0.5, roughness: 0.2 }),
  wheel: mat(0x111111, { roughness: 0.9 }),
  police: mat(0x1e3a8a),
  policeStripe: mat(0xffffff),
  ped: [mat(0xef4444), mat(0x10b981), mat(0x6366f1), mat(0xf472b6), mat(0xfacc15), mat(0x14b8a6)],
  pedHead: mat(0xe8b98a),
  lamp: mat(0x222222, { metalness: 0.6 }),
  lampLight: mat(0xfff2b0, { emissive: 0xfff2b0, emissiveIntensity: 1 }),
  crate: mat(0xb45309),
  bullet: mat(0xfff1a8, { emissive: 0xfff1a8, emissiveIntensity: 2 }),
  hospital: mat(0xf8fafc),
  hospitalCross: mat(0xef4444, { emissive: 0xef4444, emissiveIntensity: 0.6 }),
  target: mat(0xff4d4d, { emissive: 0xff4d4d, emissiveIntensity: 0.5 })
};

export function buildingMaterial(i: number): THREE.MeshStandardMaterial {
  return Materials.building[i % Materials.building.length];
}
export function carMaterial(i: number): THREE.MeshStandardMaterial {
  return Materials.carBody[i % Materials.carBody.length];
}
export function pedMaterial(i: number): THREE.MeshStandardMaterial {
  return Materials.ped[i % Materials.ped.length];
}
