/**
 * utils.js - Shared math and helper utilities.
 *
 * Common primitives used across the codebase: random/pick/clamp/lerp, frame-
 * rate-independent exponential damping (damp/dampAngle), a seedable mulberry32
 * RNG for procedural generation, AABB and circle-vs-AABB collision resolution,
 * vector shorthands, smoothstep, and a recursive geometry/material disposer.
 */
import * as THREE from "three";

export const TAU = Math.PI * 2;

export function rand(min, max) {
  return Math.random() * (max - min) + min;
}

export function randInt(min, max) {
  return Math.floor(rand(min, max + 1));
}

export function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function dampAngle(current, target, lambda, dt) {
  // shortest angular path
  let diff = target - current;
  while (diff > Math.PI) diff -= TAU;
  while (diff < -Math.PI) diff += TAU;
  return current + diff * (1 - Math.exp(-lambda * dt));
}

export function damp(current, target, lambda, dt) {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

// Seedable PRNG for procedural generation - mulberry32
export function makeRng(seed = 1337) {
  let s = seed >>> 0;
  return function () {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
export const v2 = (x = 0, y = 0) => new THREE.Vector2(x, y);

export function disposeObject(obj) {
  obj.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material.dispose();
      }
    }
  });
}

// Simple AABB collision used for buildings vs vehicle/player.
export function aabbCollide(ax, az, ahw, ahd, bx, bz, bhw, bhd) {
  return (
    Math.abs(ax - bx) < ahw + bhw && Math.abs(az - bz) < ahd + bhd
  );
}

// Resolve circle (px,pz,radius) vs AABB (bx,bz,bhw,bhd) by pushing circle out.
// Returns new {x, z} and a collision normal {nx, nz} or null if no collision.
export function resolveCircleAabb(px, pz, radius, bx, bz, bhw, bhd) {
  const dx = px - bx;
  const dz = pz - bz;
  const clampedX = clamp(dx, -bhw, bhw);
  const clampedZ = clamp(dz, -bhd, bhd);
  const closestX = bx + clampedX;
  const closestZ = bz + clampedZ;
  const diffX = px - closestX;
  const diffZ = pz - closestZ;
  const distSq = diffX * diffX + diffZ * diffZ;
  if (distSq >= radius * radius) return null;
  const dist = Math.sqrt(distSq) || 0.0001;
  const nx = diffX / dist;
  const nz = diffZ / dist;
  const overlap = radius - dist;
  return {
    x: px + nx * overlap,
    z: pz + nz * overlap,
    nx,
    nz,
    overlap,
  };
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
