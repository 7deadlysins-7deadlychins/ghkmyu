// localStorage persistence for the MVP: money, player position, current mission index.

export interface SaveData {
  money: number;
  x: number;
  y: number;
  z: number;
  missionIndex: number;
  version: number;
}

const KEY = 'mini-gta6-save-v1';

export const Save = {
  load(): SaveData | null {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      return JSON.parse(raw) as SaveData;
    } catch {
      return null;
    }
  },

  save(data: SaveData) {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      /* ignore quota / private mode errors */
    }
  },

  clear() {
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  }
};
