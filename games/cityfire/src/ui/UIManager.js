// All DOM/HUD work lives here so gameplay code never touches the document.
import { WEAPONS, WEAPON_ORDER } from '../weapons/WeaponDefs.js';
import { SHOP_CATALOGUES } from '../systems/Economy.js';
import { CITY, lineAt, roadWidth } from '../world/CityLayout.js';
import { clamp, lerp, formatMoney, distance2D } from '../core/Utils.js';

const $ = (id) => document.getElementById(id);

export class UIManager {
  constructor(game) {
    this.game = game;
    this.el = {
      hud: $('hud'),
      crosshair: $('crosshair'),
      hitmarker: $('hitmarker'),
      vignette: $('vignette'),
      lowhealth: $('lowhealth'),
      dmgDir: $('dmg-dir'),
      healthFill: $('health-fill'), healthNum: $('health-num'),
      armorFill: $('armor-fill'), armorNum: $('armor-num'),
      speedo: $('speedo'), speedNum: $('speed-num'), vehicleFill: $('vehicle-fill'),
      weaponName: $('weapon-name'), ammo: $('ammo'), ammoMag: $('ammo-mag'), ammoRes: $('ammo-res'),
      slots: $('weapon-slots'), reloadHint: $('reload-hint'),
      money: $('money'), stars: $('stars'), wantedNote: $('wanted-note'),
      missionPanel: $('mission-panel'), missionTitle: $('mission-title'),
      missionObjective: $('mission-objective'), missionDist: $('mission-dist'),
      radar: $('radar-canvas'),
      interact: $('interact-prompt'),
      toastWrap: $('toast-wrap'),
      banner: $('banner'), bannerTitle: $('banner-title'), bannerSub: $('banner-sub'),
      pause: $('pause-screen'), map: $('map-screen'), mapCanvas: $('map-canvas'),
      inv: $('inv-screen'), invList: $('inv-list'),
      shop: $('shop-screen'), shopTitle: $('shop-title'), shopList: $('shop-list'), shopMoney: $('shop-money'),
      death: $('death-screen'), deathSub: $('death-sub'),
      start: $('start-screen'), loadingBar: $('loading-bar'), loadingText: $('loading-text'),
      startActions: $('start-actions'), btnContinue: $('btn-continue'),
      saveStatus: $('save-status'),
    };
    this.radarCtx = this.el.radar?.getContext('2d') || null;
    this.mapCtx = this.el.mapCanvas?.getContext('2d') || null;

    this.crosshairEls = this.el.crosshair ? Array.from(this.el.crosshair.querySelectorAll('.ch')) : [];
    this.toasts = [];
    this.shopOpen = null;
    this.hitmarkerTimer = 0;
    this.dmgFlash = 0;
    this._lastMoney = -1;
    this._radarTimer = 0;
    this._promptText = '';
    this._bannerTimer = 0;

    this.buildSlots();
  }

  // ============================================================== primitives
  buildSlots() {
    if (!this.el.slots) return;
    this.el.slots.innerHTML = '';
    for (const id of WEAPON_ORDER) {
      const d = document.createElement('div');
      d.className = 'slot';
      d.dataset.weapon = id;
      d.textContent = WEAPONS[id].slot + ' ' + WEAPONS[id].short;
      this.el.slots.appendChild(d);
    }
  }

  toast(text, kind = 'info') {
    if (!this.el.toastWrap) return;
    const d = document.createElement('div');
    d.className = 'toast ' + kind;
    d.textContent = text;
    this.el.toastWrap.appendChild(d);
    const entry = { el: d, life: 3.6 };
    this.toasts.push(entry);
    while (this.toasts.length > 4) {
      const old = this.toasts.shift();
      old.el.remove();
    }
  }

  banner(title, sub = '') {
    const b = this.el.banner;
    if (!b) return;
    this.el.bannerTitle.textContent = title;
    this.el.bannerSub.textContent = sub;
    b.classList.remove('hidden', 'show');
    void b.offsetWidth;                 // restart the CSS animation
    b.classList.add('show');
    this._bannerTimer = 3.4;
  }

  hitMarker(headshot, kill) {
    const h = this.el.hitmarker;
    if (!h) return;
    h.classList.remove('show');
    h.classList.toggle('kill', !!kill);
    void h.offsetWidth;
    h.classList.add('show');
  }

  setInteractPrompt(html) { this._promptText = html; }

  // ================================================================= events
  onWeaponChanged(weapons) {
    const d = weapons.def;
    if (this.el.weaponName) this.el.weaponName.textContent = d.short;
    if (this.el.ammoMag) this.el.ammoMag.textContent = weapons.magAmmo;
    if (this.el.ammoRes) this.el.ammoRes.textContent = weapons.reserveAmmo;
    if (this.el.ammo) this.el.ammo.classList.toggle('low', weapons.magAmmo <= Math.ceil(d.magSize * 0.25));
    if (this.el.reloadHint) {
      this.el.reloadHint.classList.toggle('hidden',
        !(weapons.magAmmo === 0 && weapons.reserveAmmo > 0 && !weapons.isReloading));
    }
    if (this.el.slots) {
      for (const child of this.el.slots.children) {
        const id = child.dataset.weapon;
        child.classList.toggle('active', id === weapons.currentId);
        child.classList.toggle('empty', !weapons.owned[id]);
      }
    }
  }

  onMoneyChanged(money, delta = 0, reason = '') {
    if (this.el.money) {
      this.el.money.textContent = formatMoney(money);
      if (delta) {
        this.el.money.classList.remove('flash');
        void this.el.money.offsetWidth;
        this.el.money.classList.add('flash');
      }
    }
    if (delta > 0) this.toast(`+${formatMoney(delta)}${reason ? '  ' + reason : ''}`, 'cash');
    else if (delta < 0) this.toast(`-${formatMoney(-delta)}`, 'info');
    if (this.el.shopMoney) this.el.shopMoney.textContent = formatMoney(money);
  }

  onWantedChanged(level, previous) {
    this.renderStars(level);
    if (level > previous && level > 0) {
      this.toast(`WANTED LEVEL ${level}`, 'bad');
    } else if (level < previous) {
      if (level === 0) this.toast('You are no longer wanted', 'good');
    }
  }

  renderStars(level) {
    const s = this.el.stars;
    if (!s) return;
    if (level === 0) { s.innerHTML = ''; return; }
    let html = '';
    for (let i = 0; i < 5; i++) html += `<span class="st${i < level ? ' on' : ''}">&#9733;</span>`;
    s.innerHTML = html;
    s.classList.toggle('blink', level >= 4);
  }

  onObjectiveChanged(mission, step, missions) {
    const p = this.el.missionPanel;
    if (!p) return;
    if (!mission) { p.classList.add('hidden'); return; }
    p.classList.remove('hidden');
    this.el.missionTitle.textContent = mission.title;
    this.el.missionObjective.textContent = missions.objectiveText();
  }

  onPlayerDamaged(amount, dir, player) {
    this.dmgFlash = Math.min(1, this.dmgFlash + clamp(amount / 35, 0.2, 0.9));
    if (this.el.dmgDir && dir && (dir.x || dir.z)) {
      // Rotate a red wedge toward the shooter.
      const yaw = player.yaw;
      const ang = Math.atan2(dir.x, dir.z) - Math.atan2(-Math.sin(yaw), -Math.cos(yaw));
      const deg = (ang * 180) / Math.PI;
      this.el.dmgDir.style.background =
        `conic-gradient(from ${deg - 26}deg at 50% 50%, rgba(255,40,40,.55), rgba(255,40,40,0) 52deg)`;
      this.el.dmgDir.style.opacity = '0.85';
    }
  }

  // ================================================================= update
  update(dt) {
    const game = this.game;
    const p = game.player;

    // ---- vitals ----------------------------------------------------------
    const hp = clamp(p.health / p.maxHealth, 0, 1);
    if (this.el.healthFill) this.el.healthFill.style.transform = `scaleX(${hp})`;
    if (this.el.healthNum) this.el.healthNum.textContent = Math.ceil(p.health);
    const ar = clamp(p.armor / p.maxArmor, 0, 1);
    if (this.el.armorFill) this.el.armorFill.style.transform = `scaleX(${ar})`;
    if (this.el.armorNum) this.el.armorNum.textContent = Math.ceil(p.armor);

    // ---- damage feedback --------------------------------------------------
    this.dmgFlash = Math.max(0, this.dmgFlash - dt * 1.5);
    if (this.el.vignette) this.el.vignette.style.opacity = String(this.dmgFlash * 0.85);
    if (this.el.dmgDir) {
      const o = parseFloat(this.el.dmgDir.style.opacity || '0');
      if (o > 0) this.el.dmgDir.style.opacity = String(Math.max(0, o - dt * 1.6));
    }
    if (this.el.lowhealth) this.el.lowhealth.classList.toggle('on', hp < 0.3 && !p.dead);

    // ---- vehicle ----------------------------------------------------------
    const v = p.vehicle;
    if (this.el.speedo) {
      this.el.speedo.classList.toggle('hidden', !v);
      if (v) {
        this.el.speedNum.textContent = Math.round(v.speedKmh);
        this.el.vehicleFill.style.transform = `scaleX(${clamp(v.health / v.maxHealth, 0, 1)})`;
      }
    }

    // ---- crosshair --------------------------------------------------------
    if (this.el.crosshair) {
      const hide = !!v || p.dead;
      this.el.crosshair.style.opacity = hide ? '0' : (p.aiming ? '0.55' : '1');
      if (!hide && game.weapons) {
        const spread = game.weapons.getCrosshairSpread();
        const gap = clamp(3 + spread * 260, 3, 26);
        for (const el of this.crosshairEls) {
          const c = el.classList;
          if (c.contains('ch-t')) el.style.transform = `translateY(${-gap}px)`;
          else if (c.contains('ch-b')) el.style.transform = `translateY(${gap}px)`;
          else if (c.contains('ch-l')) el.style.transform = `translateX(${-gap}px)`;
          else el.style.transform = `translateX(${gap}px)`;
        }
      }
    }

    // ---- wanted -----------------------------------------------------------
    if (this.el.wantedNote) {
      const w = game.wanted;
      this.el.wantedNote.classList.toggle('hidden', !(w && w.level > 0 && w.evading));
    }

    // ---- mission ----------------------------------------------------------
    const missions = game.missions;
    if (missions) {
      if (missions.active) {
        this.el.missionPanel?.classList.remove('hidden');
        if (this.el.missionObjective) this.el.missionObjective.textContent = missions.objectiveText();
        if (this.el.missionTitle) this.el.missionTitle.textContent = missions.active.title;
        const t = missions.objectiveTarget;
        if (this.el.missionDist) {
          this.el.missionDist.textContent = t
            ? `${Math.round(distance2D(p.position.x, p.position.z, t.x, t.z))} m`
            : '';
        }
      } else {
        const next = missions.nextAvailable();
        if (next && missions.objectiveTarget) {
          this.el.missionPanel?.classList.remove('hidden');
          if (this.el.missionTitle) this.el.missionTitle.textContent = 'AVAILABLE';
          if (this.el.missionObjective) this.el.missionObjective.textContent = next.title;
          if (this.el.missionDist) {
            this.el.missionDist.textContent =
              `${Math.round(distance2D(p.position.x, p.position.z, next.start.x, next.start.z))} m  ·  go to the marker`;
          }
        } else {
          this.el.missionPanel?.classList.add('hidden');
        }
      }
    }

    // ---- toasts -----------------------------------------------------------
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      const t = this.toasts[i];
      t.life -= dt;
      if (t.life < 0.5) t.el.classList.add('fade');
      if (t.life <= 0) { t.el.remove(); this.toasts.splice(i, 1); }
    }
    if (this._bannerTimer > 0) {
      this._bannerTimer -= dt;
      if (this._bannerTimer <= 0) this.el.banner?.classList.add('hidden');
    }

    // ---- interact prompt --------------------------------------------------
    if (this.el.interact) {
      if (this._promptText) {
        this.el.interact.innerHTML = this._promptText;
        this.el.interact.classList.remove('hidden');
      } else {
        this.el.interact.classList.add('hidden');
      }
      this._promptText = '';
    }

    // ---- radar ------------------------------------------------------------
    this._radarTimer -= dt;
    if (this._radarTimer <= 0) {
      this._radarTimer = 1 / 20;        // 20 Hz is plenty
      this.drawRadar();
    }
  }

  // ================================================================== radar
  drawRadar() {
    const ctx = this.radarCtx;
    if (!ctx) return;
    const game = this.game;
    const p = game.player;
    const S = this.el.radar.width;
    const C = S / 2;
    const RANGE = 118;
    const k = C / RANGE;
    const yaw = p.inVehicle && p.vehicle ? p.vehicle.heading : p.yaw;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);

    const proj = (wx, wz) => {
      const rx = wx - p.position.x, rz = wz - p.position.z;
      return [C + (rx * cos - rz * sin) * k, C + (rx * sin + rz * cos) * k];
    };

    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(C, C, C - 2, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = '#0b0f16';
    ctx.fillRect(0, 0, S, S);

    // blocks
    const layout = game.world.layout;
    ctx.fillStyle = '#1b2230';
    for (const b of layout.blocks) {
      if (Math.abs(b.cx - p.position.x) > RANGE + 60 || Math.abs(b.cz - p.position.z) > RANGE + 60) continue;
      const c0 = proj(b.padX0, b.padZ0), c1 = proj(b.padX1, b.padZ0);
      const c2 = proj(b.padX1, b.padZ1), c3 = proj(b.padX0, b.padZ1);
      ctx.beginPath();
      ctx.moveTo(c0[0], c0[1]); ctx.lineTo(c1[0], c1[1]);
      ctx.lineTo(c2[0], c2[1]); ctx.lineTo(c3[0], c3[1]);
      ctx.closePath();
      ctx.fill();
    }

    // roads as lines
    ctx.strokeStyle = '#39414f';
    ctx.lineWidth = 3;
    for (let i = 0; i < CITY.LINES; i++) {
      const x = lineAt(i);
      if (Math.abs(x - p.position.x) < RANGE + 90) {
        const a = proj(x, p.position.z - RANGE - 90), b = proj(x, p.position.z + RANGE + 90);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      }
      const z = lineAt(i);
      if (Math.abs(z - p.position.z) < RANGE + 90) {
        const a = proj(p.position.x - RANGE - 90, z), b = proj(p.position.x + RANGE + 90, z);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      }
    }

    const blip = (wx, wz, color, size = 5, shape = 'dot') => {
      const [x, y] = proj(wx, wz);
      if (x < -10 || y < -10 || x > S + 10 || y > S + 10) return;
      ctx.fillStyle = color;
      if (shape === 'square') {
        ctx.fillRect(x - size, y - size, size * 2, size * 2);
      } else {
        ctx.beginPath();
        ctx.arc(x, y, size, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // shops / landmarks
    for (const s of game.world.shops) {
      const color = { gunshop: '#7bff8f', safehouse: '#c58cff', store: '#ff9a3c', garage: '#ff9a3c', gasmart: '#ff9a3c' }[s.kind] || '#8aa';
      blip(s.x, s.z, color, 4.5, 'square');
    }

    // vehicles
    for (const v of game.vehicles.vehicles) {
      if (v.destroyed) continue;
      blip(v.position.x, v.position.z, v.isPolice ? '#5aa6ff' : '#6f7a88', v.isPolice ? 5 : 3.5);
    }
    // police on foot
    for (const c of game.npcs.police) {
      if (c.dead) continue;
      blip(c.position.x, c.position.z, '#ff4d5a', 5.5);
    }
    // hostiles
    for (const e of game.npcs.enemies) {
      if (e.dead) continue;
      blip(e.position.x, e.position.z, '#ff8a3c', 4.5);
    }

    // wanted search circle
    const w = game.wanted;
    if (w && w.level > 0 && w.hasBeenSeen) {
      const [sx, sy] = proj(w.searchPoint.x, w.searchPoint.z);
      ctx.strokeStyle = 'rgba(255,77,90,.55)';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(sx, sy, w.searchRadius * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // objective
    const target = game.missions?.objectiveTarget;
    if (target) {
      const [tx, ty] = proj(target.x, target.z);
      const cl = Math.hypot(tx - C, ty - C);
      let ex = tx, ey = ty;
      if (cl > C - 12) {           // clamp to the rim with an arrow
        ex = C + (tx - C) / cl * (C - 12);
        ey = C + (ty - C) / cl * (C - 12);
      }
      ctx.fillStyle = '#ffd23f';
      ctx.beginPath();
      ctx.arc(ex, ey, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,210,63,.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ex, ey, 10, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();

    // player arrow
    ctx.fillStyle = '#63d2ff';
    ctx.beginPath();
    ctx.moveTo(C, C - 9);
    ctx.lineTo(C - 6.5, C + 7);
    ctx.lineTo(C, C + 3.5);
    ctx.lineTo(C + 6.5, C + 7);
    ctx.closePath();
    ctx.fill();
  }

  // ==================================================================== map
  drawMap() {
    const ctx = this.mapCtx;
    if (!ctx) return;
    const game = this.game;
    const S = this.el.mapCanvas.width;
    const src = game.world.mapCanvas;
    ctx.clearRect(0, 0, S, S);
    if (src) ctx.drawImage(src, 0, 0, S, S);

    const w2c = (v) => (v + CITY.HALF) * S / (CITY.HALF * 2);
    const dot = (x, z, color, r = 6) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(w2c(x), w2c(z), r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.6)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };
    const label = (x, z, text) => {
      ctx.fillStyle = 'rgba(230,238,248,.85)';
      ctx.font = '11px Bahnschrift, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(text, w2c(x), w2c(z) - 10);
    };

    for (const s of game.world.shops) {
      const color = { gunshop: '#7bff8f', safehouse: '#c58cff', store: '#ff9a3c', garage: '#ff9a3c', gasmart: '#ff9a3c' }[s.kind] || '#8aa';
      dot(s.x, s.z, color, 5);
      if (s.kind !== 'gasmart') label(s.x, s.z, s.name);
    }
    for (const c of game.npcs.police) if (!c.dead) dot(c.position.x, c.position.z, '#ff4d5a', 4);
    for (const v of game.vehicles.vehicles) if (v.isPolice && !v.destroyed) dot(v.position.x, v.position.z, '#ff4d5a', 4);

    const w = game.wanted;
    if (w && w.level > 0 && w.hasBeenSeen) {
      ctx.strokeStyle = 'rgba(255,77,90,.7)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 6]);
      ctx.beginPath();
      ctx.arc(w2c(w.searchPoint.x), w2c(w.searchPoint.z), w.searchRadius * S / (CITY.HALF * 2), 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const t = game.missions?.objectiveTarget;
    if (t) {
      dot(t.x, t.z, '#ffd23f', 8);
      label(t.x, t.z, game.missions.active ? 'OBJECTIVE' : 'MISSION');
    }

    // player
    const p = game.player;
    const px = w2c(p.position.x), py = w2c(p.position.z);
    const yaw = p.inVehicle && p.vehicle ? p.vehicle.heading : p.yaw;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-yaw + Math.PI);
    ctx.fillStyle = '#63d2ff';
    ctx.beginPath();
    ctx.moveTo(0, -10); ctx.lineTo(-7, 8); ctx.lineTo(0, 4); ctx.lineTo(7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ================================================================ screens
  showMap(show) {
    if (!this.el.map) return;
    this.el.map.classList.toggle('hidden', !show);
    if (show) this.drawMap();
  }

  showInventory(show) {
    if (!this.el.inv) return;
    this.el.inv.classList.toggle('hidden', !show);
    if (!show) return;
    const g = this.game;
    let html = '';
    for (const id of WEAPON_ORDER) {
      const d = WEAPONS[id];
      const owned = g.weapons.owned[id];
      html += `<div class="inv-row" style="opacity:${owned ? 1 : 0.4}">
        <div class="n">${d.name}<div class="d">${d.desc}</div></div>
        <div class="tag2">${owned ? `${g.weapons.mag[id]} / ${g.weapons.reserve[id]}` : 'NOT OWNED'}</div>
      </div>`;
    }
    html += `<div class="inv-row"><div class="n">Cash<div class="d">Spend it at Ammu-City</div></div>
      <div class="tag2">${formatMoney(g.economy.money)}</div></div>`;
    html += `<div class="inv-row"><div class="n">Record<div class="d">Kills · missions · shots fired</div></div>
      <div class="tag2">${g.stats.kills} · ${g.stats.missionsCompleted} · ${g.stats.shotsFired}</div></div>`;
    this.el.invList.innerHTML = html;
  }

  openShop(kind) {
    const cat = SHOP_CATALOGUES[kind];
    if (!cat || !this.el.shop) return false;
    this.shopOpen = kind;
    this.el.shop.classList.remove('hidden');
    this.el.shopTitle.textContent = cat.title;
    this.renderShop();
    return true;
  }

  closeShop() {
    this.shopOpen = null;
    this.el.shop?.classList.add('hidden');
  }

  renderShop() {
    if (!this.shopOpen || !this.el.shopList) return;
    const g = this.game;
    const cat = SHOP_CATALOGUES[this.shopOpen];
    this.el.shopMoney.textContent = formatMoney(g.economy.money);
    this.el.shopList.innerHTML = '';
    for (const item of cat.items) {
      const owned = item.kind === 'weapon' && g.weapons.owned[item.weapon];
      const row = document.createElement('div');
      row.className = 'shop-row' + (owned ? ' owned' : '');
      row.innerHTML = `<div class="n">${item.name}<div class="d">${item.desc}</div></div>
        <div class="p">${item.price ? formatMoney(item.price) : 'FREE'}</div>`;
      const btn = document.createElement('button');
      btn.textContent = owned ? 'OWNED' : 'BUY';
      btn.disabled = owned || (item.price > 0 && !g.economy.canAfford(item.price));
      btn.addEventListener('click', () => {
        const res = g.economy.buy(item);
        this.toast(res.message, res.ok ? 'good' : 'bad');
        this.renderShop();
        g.ui.onWeaponChanged(g.weapons);
      });
      row.appendChild(btn);
      this.el.shopList.appendChild(row);
    }
  }

  showDeath(show, lostMoney = 0) {
    if (!this.el.death) return;
    this.el.death.classList.toggle('hidden', !show);
    if (show && this.el.deathSub) {
      this.el.deathSub.textContent = lostMoney > 0
        ? `Hospital bills: ${formatMoney(lostMoney)}`
        : 'No charge this time';
    }
  }

  showPause(show) {
    this.el.pause?.classList.toggle('hidden', !show);
  }

  setLoading(pct, text) {
    if (this.el.loadingBar) this.el.loadingBar.style.width = pct + '%';
    if (this.el.loadingText) this.el.loadingText.textContent = text;
  }

  showStartActions(hasSave) {
    this.el.startActions?.classList.remove('hidden');
    if (this.el.btnContinue) this.el.btnContinue.style.display = hasSave ? '' : 'none';
    if (this.el.loadingText) this.el.loadingText.textContent = 'Ready';
  }

  hideStart() { this.el.start?.classList.add('hidden'); }
  showHud(show) { this.el.hud?.classList.toggle('hidden', !show); }

  setSaveStatus(text) { if (this.el.saveStatus) this.el.saveStatus.textContent = text; }
}
