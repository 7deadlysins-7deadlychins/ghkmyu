import * as THREE from 'three';
import { World } from '../world/World';
import { Player } from '../entities/Player';
import { Vehicle } from '../entities/Vehicle';

// Top-down canvas minimap. Draws roads, buildings, player (arrow), vehicles,
// peds (optional dots) and the hospital within a zoomed window.

export class Minimap {
  private ctx: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;
  private zoom = 0.6; // world units -> pixels scale

  constructor(private world: World) {
    this.canvas = document.getElementById('minimap') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
  }

  draw(player: Player, vehicles: Vehicle[], peds: { position: THREE.Vector3 }[], hospital: THREE.Vector3) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const cx = W / 2;
    const cy = H / 2;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(20,28,40,0.6)';
    ctx.fillRect(0, 0, W, H);

    const pp = player.position;

    // roads
    ctx.strokeStyle = 'rgba(120,130,145,0.5)';
    ctx.lineWidth = 2;
    for (const r of this.world.data.roads) {
      const sx = cx + (r.x - pp.x) * this.zoom;
      const sy = cy + (r.z - pp.z) * this.zoom;
      ctx.beginPath();
      if (r.horizontal) {
        ctx.moveTo(sx - r.length * this.zoom, sy);
        ctx.lineTo(sx + r.length * this.zoom, sy);
      } else {
        ctx.moveTo(sx, sy - r.length * this.zoom);
        ctx.lineTo(sx, sy + r.length * this.zoom);
      }
      ctx.stroke();
    }

    // buildings
    ctx.fillStyle = 'rgba(90,100,115,0.7)';
    for (const b of this.world.data.buildings) {
      const sx = cx + (b.x - pp.x) * this.zoom;
      const sy = cy + (b.z - pp.z) * this.zoom;
      const w = b.w * this.zoom;
      const d = b.d * this.zoom;
      ctx.fillRect(sx - w / 2, sy - d / 2, w, d);
    }

    // hospital
    const hx = cx + (hospital.x - pp.x) * this.zoom;
    const hy = cy + (hospital.z - pp.z) * this.zoom;
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(hx - 3, hy - 3, 6, 6);

    // peds
    ctx.fillStyle = 'rgba(255,200,120,0.8)';
    for (const p of peds) {
      const sx = cx + (p.position.x - pp.x) * this.zoom;
      const sy = cy + (p.position.z - pp.z) * this.zoom;
      if (sx < 0 || sx > W || sy < 0 || sy > H) continue;
      ctx.fillRect(sx - 1, sy - 1, 2, 2);
    }

    // vehicles
    for (const v of vehicles) {
      const sx = cx + (v.position.x - pp.x) * this.zoom;
      const sy = cy + (v.position.z - pp.z) * this.zoom;
      if (sx < 0 || sx > W || sy < 0 || sy > H) continue;
      ctx.fillStyle = v.isPolice ? '#3b82f6' : '#e5e7eb';
      ctx.fillRect(sx - 2, sy - 2, 4, 4);
    }

    // player arrow
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.atan2(pp.x - pp.x, 0)); // player always faces up on minimap
    ctx.fillStyle = '#ffd34d';
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(4, 5);
    ctx.lineTo(-4, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
