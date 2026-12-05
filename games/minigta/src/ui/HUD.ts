import { WEAPONS } from '../entities/Weapon';

// DOM-based HUD: health/armor bars, money, weapon name, wanted stars, mission
// text, and a transient toast. Reads from a snapshot each frame.

export interface HudSnapshot {
  health: number;
  armor: number;
  money: number;
  weaponName: string;
  ammo: number;
  wanted: number;
  missionTitle: string;
  missionObjective: string;
}

export class HUD {
  private healthFill = document.getElementById('healthFill') as HTMLElement;
  private armorFill = document.getElementById('armorFill') as HTMLElement;
  private moneyEl = document.getElementById('money') as HTMLElement;
  private weaponEl = document.getElementById('weapon') as HTMLElement;
  private wantedEl = document.getElementById('wanted') as HTMLElement;
  private missionEl = document.querySelector('#mission .title') as HTMLElement;
  private missionObjEl = document.querySelector('#mission .obj') as HTMLElement;
  private toastEl = document.getElementById('toast') as HTMLElement;
  private root = document.getElementById('hud') as HTMLElement;
  private toastTimer = 0;

  show() { this.root.classList.remove('hidden'); }

  update(s: HudSnapshot) {
    this.healthFill.style.width = `${Math.max(0, Math.min(100, s.health))}%`;
    this.armorFill.style.width = `${Math.max(0, Math.min(100, s.armor))}%`;
    this.moneyEl.textContent = `$${s.money}`;
    const w = WEAPONS.find((x) => x.name === s.weaponName);
    const ammoStr = w && w.magSize !== Infinity ? ` (${s.ammo})` : '';
    this.weaponEl.textContent = `${s.weaponName}${ammoStr}`;
    this.renderWanted(s.wanted);
    this.missionEl.textContent = s.missionTitle;
    this.missionObjEl.textContent = s.missionObjective;
  }

  private renderWanted(level: number) {
    let html = '';
    for (let i = 0; i < 5; i++) {
      html += i < level ? '<span class="star">★</span>' : '<span class="empty">★</span>';
    }
    this.wantedEl.innerHTML = html;
  }

  toast(msg: string, seconds = 2) {
    this.toastEl.textContent = msg;
    this.toastEl.style.opacity = '1';
    this.toastTimer = seconds;
  }

  tick(dt: number) {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.style.opacity = '0';
    }
  }
}
