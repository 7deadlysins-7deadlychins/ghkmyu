import * as THREE from 'three';
import { Player } from '../entities/Player';
import { Vehicle } from '../entities/Vehicle';

// Lightweight mission system. Each mission has a title, an objective string,
// a check() that returns progress, and a reward. The Game advances missions on
// completion.

export interface Mission {
  id: string;
  title: string;
  objective: string;
  reward: number;
  check: (ctx: MissionContext) => boolean;
}

export interface MissionContext {
  player: Player;
  vehicles: Vehicle[];
  money: number;
  wantedLevel: number;
  nearestVehicle: () => Vehicle | null;
  distanceToHospital: () => number;
}

export const MISSIONS: Mission[] = [
  {
    id: 'steal',
    title: 'Mission 1: Hot Wheels',
    objective: 'Steal a car (press E near one) and drive 40m away.',
    reward: 500,
    check: (c) => {
      const v = c.nearestVehicle();
      if (!v) return false;
      return v.active || c.player.inVehicle;
    }
  },
  {
    id: 'chaos',
    title: 'Mission 2: Public Enemy',
    objective: 'Raise your wanted level to at least 2 stars.',
    reward: 800,
    check: (c) => c.wantedLevel >= 2
  },
  {
    id: 'escape',
    title: 'Mission 3: Lose The Heat',
    objective: 'Get your wanted level back down to 0 stars.',
    reward: 1200,
    check: (c) => c.wantedLevel === 0
  }
];

export class MissionSystem {
  index = 0;
  completed: string[] = [];

  constructor(private ctx: () => MissionContext) {}

  get current(): Mission | null {
    return this.index < MISSIONS.length ? MISSIONS[this.index] : null;
  }

  update(): { justCompleted: Mission | null } {
    const m = this.current;
    if (!m) return { justCompleted: null };
    if (this.completed.includes(m.id)) return { justCompleted: null };
    if (m.check(this.ctx())) {
      this.completed.push(m.id);
      this.index += 1;
      return { justCompleted: m };
    }
    return { justCompleted: null };
  }

  reset() {
    this.index = 0;
    this.completed = [];
  }
}
