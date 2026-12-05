/**
 * ui.js - HUD and minimap renderer.
 *
 * Wraps the DOM HUD (status line, speedometer, health/armor bars, cash, wanted
 * stars, clock, prompts, and timed toasts) behind small setter methods. Also
 * draws the rotating canvas minimap: road grid, beach, buildings, vehicle and
 * dinosaur blips, and the centered player marker.
 */
import { CITY } from "./world.js";

export class UI {
  constructor() {
    this.el = {
      hud: document.getElementById("hud"),
      status: document.getElementById("status-line"),
      speedo: document.getElementById("speedo"),
      speedNum: document.getElementById("speed-num"),
      gear: document.getElementById("gear"),
      minimap: document.getElementById("minimap"),
      health: document.getElementById("health-fill"),
      armor: document.getElementById("armor-fill"),
      prompt: document.getElementById("prompt"),
      toast: document.getElementById("toast"),
      clockTime: document.getElementById("clock-time"),
      cash: document.getElementById("cash"),
      stars: document.getElementById("stars"),
    };
    this.mapCtx = this.el.minimap.getContext("2d");
    this.mapSize = this.el.minimap.width;
    this.mapHalf = this.mapSize / 2;
    this.mapRangeMeters = 220;
    this._toastTimeout = null;
  }

  showHud(visible = true) {
    this.el.hud.classList.toggle("hidden", !visible);
  }

  setStatus(text) {
    this.el.status.textContent = text;
  }

  showSpeedo(visible) {
    this.el.speedo.classList.toggle("hidden", !visible);
  }

  setSpeed(mph, gear = "D") {
    this.el.speedNum.textContent = Math.round(mph);
    this.el.gear.textContent = gear;
  }

  setHealth(pct) {
    this.el.health.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }
  setArmor(pct) {
    this.el.armor.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }
  setCash(n) {
    this.el.cash.textContent = n;
  }
  setStars(n) {
    this.el.stars.textContent = n > 0 ? "★".repeat(n) : "—";
  }
  setClock(text) {
    this.el.clockTime.textContent = text;
  }

  showPrompt(text) {
    if (text) {
      this.el.prompt.innerHTML = text;
      this.el.prompt.classList.remove("hidden");
    } else {
      this.el.prompt.classList.add("hidden");
    }
  }

  toast(text, ms = 2400) {
    this.el.toast.textContent = text;
    this.el.toast.classList.remove("hidden");
    this.el.toast.style.opacity = 1;
    if (this._toastTimeout) clearTimeout(this._toastTimeout);
    this._toastTimeout = setTimeout(() => {
      this.el.toast.style.opacity = 0;
      setTimeout(() => this.el.toast.classList.add("hidden"), 400);
    }, ms);
  }

  drawMinimap(player, world, vehicles, dinos = null) {
    const ctx = this.mapCtx;
    const size = this.mapSize;
    const half = this.mapHalf;
    const range = this.mapRangeMeters;
    const scale = half / range;

    // Background
    ctx.save();
    ctx.clearRect(0, 0, size, size);
    // Clip to circle
    ctx.beginPath();
    ctx.arc(half, half, half - 2, 0, Math.PI * 2);
    ctx.clip();

    // Sky bg
    const grad = ctx.createRadialGradient(half, half, 8, half, half, half);
    grad.addColorStop(0, "rgba(255, 62, 165, 0.35)");
    grad.addColorStop(1, "rgba(10, 4, 30, 0.85)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Player position is "0,0" on minimap; rotate map by -player heading so up is forward.
    const headingForView = player.cameraYaw ?? 0; // We'll let caller pass camera yaw via player object
    ctx.translate(half, half);
    ctx.rotate(-headingForView);

    // Draw road network (long strips covering grid lines) — derived from CITY constants.
    ctx.strokeStyle = "rgba(255,255,255,0.4)";
    ctx.lineWidth = Math.max(2, CITY.roadWidth * scale * 0.5);
    const worldEdge = CITY.worldHalf;
    for (let i = 0; i <= CITY.gridSize; i++) {
      const at = -worldEdge + i * CITY.cell - CITY.cell + CITY.blockSize / 2 + CITY.roadWidth / 2;
      // Horizontal line at z = at -> draw as horizontal line on the map (in world coords)
      const z = at - player.position.z;
      ctx.beginPath();
      ctx.moveTo(-worldEdge * scale, z * scale);
      ctx.lineTo(worldEdge * scale, z * scale);
      ctx.stroke();

      // Vertical line at x = at
      const x = at - player.position.x;
      ctx.beginPath();
      ctx.moveTo(x * scale, -worldEdge * scale);
      ctx.lineTo(x * scale, worldEdge * scale);
      ctx.stroke();
    }

    // Beach indicator (sand-colored band)
    {
      ctx.fillStyle = "rgba(232, 209, 153, 0.6)";
      const z = CITY.beachStart - player.position.z;
      ctx.fillRect(-worldEdge * scale, z * scale, worldEdge * 2 * scale, 60 * scale);
      ctx.fillStyle = "rgba(50, 90, 180, 0.55)";
      ctx.fillRect(-worldEdge * scale, (z + 60) * scale, worldEdge * 2 * scale, 600 * scale);
    }

    // Buildings as small filled rects
    ctx.fillStyle = "rgba(255, 62, 165, 0.85)";
    for (const o of world.obstacles) {
      const dx = (o.x - player.position.x) * scale;
      const dz = (o.z - player.position.z) * scale;
      // cull
      if (Math.abs(dx) > half + 10 || Math.abs(dz) > half + 10) continue;
      ctx.fillRect(dx - o.hw * scale, dz - o.hd * scale, o.hw * 2 * scale, o.hd * 2 * scale);
    }

    // Vehicles as cyan dots
    if (vehicles) {
      ctx.fillStyle = "rgba(32, 233, 255, 0.95)";
      for (const v of vehicles) {
        if (v.driver) continue; // skip player's car (it'll be the center triangle)
        const dx = (v.position.x - player.position.x) * scale;
        const dz = (v.position.z - player.position.z) * scale;
        if (Math.abs(dx) > half || Math.abs(dz) > half) continue;
        ctx.beginPath();
        ctx.arc(dx, dz, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Dinosaur blips — green for ground, lime for flying.
    if (dinos && typeof dinos.forEachBlip === "function") {
      dinos.forEachBlip((wx, wz, kind, isFlying) => {
        const dx = (wx - player.position.x) * scale;
        const dz = (wz - player.position.z) * scale;
        if (Math.abs(dx) > half || Math.abs(dz) > half) return;
        if (isFlying) {
          ctx.fillStyle = "rgba(170, 255, 90, 0.95)";
          ctx.beginPath();
          ctx.moveTo(dx, dz - 3);
          ctx.lineTo(dx + 3, dz + 2);
          ctx.lineTo(dx - 3, dz + 2);
          ctx.closePath();
          ctx.fill();
        } else if (kind === "trex" || kind === "brachiosaurus") {
          // Big dinos: bold green dot with outline
          ctx.fillStyle = "rgba(60, 220, 80, 1)";
          ctx.beginPath();
          ctx.arc(dx, dz, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
          ctx.lineWidth = 1;
          ctx.stroke();
        } else {
          ctx.fillStyle = "rgba(80, 200, 100, 0.9)";
          ctx.beginPath();
          ctx.arc(dx, dz, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }

    ctx.restore();

    // Player marker (always at center, pointing up)
    ctx.save();
    ctx.translate(half, half);
    ctx.fillStyle = "#fff";
    ctx.shadowColor = "rgba(255, 62, 165, 0.9)";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Outline
    ctx.strokeStyle = "rgba(255, 62, 165, 0.7)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(half, half, half - 2, 0, Math.PI * 2);
    ctx.stroke();
  }
}
