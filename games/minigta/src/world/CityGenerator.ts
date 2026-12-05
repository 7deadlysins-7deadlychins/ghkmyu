// Procedural grid city layout. Produces a deterministic road network + building
// blocks. Pure data — no Three.js / Rapier here, so it's easy to reason about.

export interface RoadSegment {
  x: number; z: number;      // centre
  horizontal: boolean;       // true = runs along X, false = runs along Z
  length: number;
}

export interface BuildingBlock {
  x: number; z: number;      // centre
  w: number; d: number;      // footprint
  h: number;                 // height
  variant: number;
}

export interface CityData {
  size: number;              // half-extent of the world
  blockSize: number;
  roads: RoadSegment[];
  buildings: BuildingBlock[];
  intersections: { x: number; z: number }[];
}

export function generateCity(blocks = 6, blockSize = 60): CityData {
  const roads: RoadSegment[] = [];
  const buildings: BuildingBlock[] = [];
  const intersections: { x: number; z: number }[] = [];

  const size = (blocks * blockSize) / 2;
  const step = blockSize;

  // Road lines along X and Z at each grid line
  for (let i = 0; i <= blocks; i++) {
    const p = -size + i * step;
    roads.push({ x: 0, z: p, horizontal: true, length: size * 2 });
    roads.push({ x: p, z: 0, horizontal: false, length: size * 2 });
  }

  // Intersections
  for (let i = 0; i <= blocks; i++) {
    for (let j = 0; j <= blocks; j++) {
      intersections.push({ x: -size + i * step, z: -size + j * step });
    }
  }

  // Buildings inside each block (leave road margins)
  const roadHalf = 5;       // half road width
  const margin = roadHalf + 4;
  let seed = 1337;
  const rand = () => {
    // simple deterministic LCG
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  for (let i = 0; i < blocks; i++) {
    for (let j = 0; j < blocks; j++) {
      const cx = -size + i * step + step / 2;
      const cz = -size + j * step + step / 2;
      // 1-2 buildings per block
      const count = rand() > 0.5 ? 2 : 1;
      if (count === 1) {
        const w = step - margin * 2;
        const d = step - margin * 2;
        const h = 12 + rand() * 40;
        buildings.push({ x: cx, z: cz, w, d, h, variant: Math.floor(rand() * 5) });
      } else {
        const half = (step - margin * 2) / 2 - 2;
        const h1 = 12 + rand() * 30;
        const h2 = 12 + rand() * 30;
        buildings.push({ x: cx - half / 2 - 1, z: cz, w: half, d: step - margin * 2, h: h1, variant: Math.floor(rand() * 5) });
        buildings.push({ x: cx + half / 2 + 1, z: cz, w: half, d: step - margin * 2, h: h2, variant: Math.floor(rand() * 5) });
      }
    }
  }

  return { size, blockSize, roads, buildings, intersections };
}
