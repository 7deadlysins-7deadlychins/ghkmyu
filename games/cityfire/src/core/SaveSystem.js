// localStorage save/load with a version guard and full try/catch fallbacks.
const KEY = 'cityfire.save.v1';
const SETTINGS_KEY = 'cityfire.settings.v1';

export class SaveSystem {
  constructor() { this.available = this._probe(); }

  _probe() {
    try {
      localStorage.setItem('__cf_test', '1');
      localStorage.removeItem('__cf_test');
      return true;
    } catch {
      console.warn('[save] localStorage unavailable - progress will not persist');
      return false;
    }
  }

  hasSave() {
    if (!this.available) return false;
    try { return !!localStorage.getItem(KEY); } catch { return false; }
  }

  save(game) {
    if (!this.available) return false;
    try {
      const p = game.player;
      const data = {
        v: 1,
        time: Date.now(),
        money: game.economy.money,
        health: p.health,
        armor: p.armor,
        pos: { x: p.position.x, y: p.position.y, z: p.position.z },
        yaw: p.yaw,
        weapons: game.weapons.serialize(),
        missions: game.missions.serialize(),
        clock: game.world.dayTime,
        stats: game.stats,
      };
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch (e) {
      console.warn('[save] failed:', e.message);
      return false;
    }
  }

  load() {
    if (!this.available) return null;
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || data.v !== 1) return null;
      return data;
    } catch (e) {
      console.warn('[save] corrupt save discarded:', e.message);
      try { localStorage.removeItem(KEY); } catch {}
      return null;
    }
  }

  apply(game, data) {
    if (!data) return false;
    try {
      game.economy.setMoney(data.money ?? 500);
      game.weapons.deserialize(data.weapons);
      game.missions.deserialize(data.missions);
      const p = game.player;
      p.health = data.health ?? 100;
      p.armor = data.armor ?? 0;
      if (data.pos) {
        // Nudge upward so a shifted world can't bury the player in geometry.
        p.teleport(data.pos.x, data.pos.z, data.pos.y + 0.2);
      }
      if (typeof data.yaw === 'number') p.yaw = data.yaw;
      if (typeof data.clock === 'number') game.world.dayTime = data.clock;
      if (data.stats) Object.assign(game.stats, data.stats);
      return true;
    } catch (e) {
      console.warn('[save] apply failed:', e.message);
      return false;
    }
  }

  clear() {
    try { localStorage.removeItem(KEY); } catch {}
  }

  // ------- settings persist separately so they survive a "restart" ---------
  loadSettings() {
    if (!this.available) return null;
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null'); }
    catch { return null; }
  }
  saveSettings(s) {
    if (!this.available) return;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch {}
  }
}
