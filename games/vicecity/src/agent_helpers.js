import * as THREE from "three";
import { CITY } from "./world.js";

// ---------------------------------------------------------------------------
// VICE — helper library for the in-game AI Game Master's `run_code` action.
//
// The interpreter compiles every `run_code` payload via
//   new Function("game", "THREE", "helpers", code)
// and invokes it with this object as `helpers`. The functions below are the
// menu of "do anything" primitives Claude reaches for so it never has to
// remember Three.js boilerplate.
//
// CONVENTIONS:
//   - Builders always default castShadow / receiveShadow to false (perf).
//   - Builders always attach a material; they never return naked geometry.
//   - Mutation helpers (place, recolor, teleport, setSky, ...) are the only
//     functions with side effects; everything else is pure.
//   - Color args accept hex numbers (0xff3ea5), CSS strings ("hotpink"),
//     "#rrggbb", or an existing THREE.Color.
// ---------------------------------------------------------------------------

const TAU_C = Math.PI * 2;
const PI_C = Math.PI;

// Coerce anything (hex, "#rrggbb", CSS name, THREE.Color, number) into a
// fresh THREE.Color. Never throws; falls back to white.
function asColor(value, fallback = 0xffffff) {
  if (value && value.isColor) return value.clone();
  if (value === undefined || value === null) return new THREE.Color(fallback);
  try {
    return new THREE.Color(value);
  } catch (_) {
    return new THREE.Color(fallback);
  }
}

// Best-effort coercion to a THREE.Vector3 from {x,y,z}, {x,z}, an obstacle
// ({x, z, mesh}), or a Vector3. Returns a fresh Vector3.
function asVec3(at, fallback) {
  if (at && at.isVector3) return at.clone();
  if (at && typeof at === "object" && ("x" in at || "z" in at)) {
    return new THREE.Vector3(
      Number(at.x) || 0,
      Number(at.y) || 0,
      Number(at.z) || 0
    );
  }
  return fallback ? fallback.clone() : new THREE.Vector3();
}

// Walk a Mesh / Group and turn shadows off on every Mesh child. Returns obj.
function killShadows(obj) {
  obj.castShadow = false;
  obj.receiveShadow = false;
  if (obj.children && obj.children.length) {
    for (const c of obj.children) killShadows(c);
  }
  return obj;
}

/**
 * Build the helpers object handed to every run_code invocation.
 *
 * @param {object} game - the live Game instance (with .scene, .player,
 *   .world, .vehicles, .traffic, .pedestrians, .pickups, .dinos,
 *   .particles, .ui, .audio, .timeOfDay, ...).
 * @returns {object} a dictionary of pure functions / accessors.
 */
export function createHelpers(game) {
  // -----------------------------------------------------------------------
  // Internal state — closed over by the helpers returned below.
  //   _animators        : id -> { fn, elapsed, ttl, name }
  //   _tagged           : tag(string) -> Object3D[]
  //   _recentAdditions  : capped queue of stuff addToScene() saw
  // None of this is exposed directly; the public API is the dictionary
  // returned at the bottom of this function.
  // -----------------------------------------------------------------------
  const MAX_ANIMATORS = 200;
  const MAX_RECENT_ADDITIONS = 50;
  const _animators = new Map();
  let _animatorIdCounter = 0;
  let _accumulatedTime = 0;
  const _tagged = new Map();
  const _recentAdditions = [];

  // -----------------------------------------------------------------------
  // World queries
  // -----------------------------------------------------------------------

  /**
   * Return the closest obstacle entry ({x, z, hw, hd, h, mesh}) to `pos`,
   * or null if no obstacles exist.
   */
  function nearestBuilding(pos = game.player.position) {
    const obs = game.world?.obstacles ?? [];
    if (!obs.length) return null;
    let best = null;
    let bestD2 = Infinity;
    for (const o of obs) {
      const dx = o.x - pos.x;
      const dz = o.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = o;
      }
    }
    return best;
  }

  /** Buildings within `radius` of `pos`, sorted nearest-first. */
  function buildingsWithin(pos = game.player.position, radius = Infinity) {
    const obs = game.world?.obstacles ?? [];
    const out = [];
    const r2 = isFinite(radius) ? radius * radius : Infinity;
    for (const o of obs) {
      const dx = o.x - pos.x;
      const dz = o.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= r2) out.push({ ob: o, d2 });
    }
    out.sort((a, b) => a.d2 - b.d2);
    return out.map((e) => e.ob);
  }

  /** Closest Vehicle or TrafficCar to `pos`. */
  function nearestVehicle(pos = game.player.position) {
    const arr = [];
    if (Array.isArray(game.vehicles)) arr.push(...game.vehicles);
    if (Array.isArray(game.traffic)) arr.push(...game.traffic);
    if (!arr.length) return null;
    let best = null;
    let bestD2 = Infinity;
    for (const v of arr) {
      if (!v?.position) continue;
      const dx = v.position.x - pos.x;
      const dz = v.position.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = v;
      }
    }
    return best;
  }

  /**
   * Closest dinosaur to `pos`. Options:
   *   includeGround  (default true)
   *   includeFlying  (default true)
   *   kind           (filter to one species)
   */
  function nearestDino(pos = game.player.position, opts = {}) {
    const includeFlying = opts.includeFlying !== false;
    const includeGround = opts.includeGround !== false;
    const kindFilter = opts.kind;
    const ground = game.dinos?.dinos ?? [];
    const fliers = game.dinos?.fliers ?? [];
    let best = null;
    let bestD2 = Infinity;
    const consider = (d) => {
      if (!d?.position) return;
      if (kindFilter && d.kind !== kindFilter) return;
      const dx = d.position.x - pos.x;
      const dz = d.position.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = d;
      }
    };
    if (includeGround) for (const d of ground) consider(d);
    if (includeFlying) for (const d of fliers) consider(d);
    return best;
  }

  /** Player position (clone — safe to mutate). */
  function playerPos() {
    return game.player.position.clone();
  }

  /**
   * Returns references to the player's body part meshes. Prefers the
   * parent-supplied `game.player.parts` map; falls back to scanning the
   * player group's children by geometry type + position when `parts` is not
   * (yet) wired up.
   *
   * Shape: { body, head, hair, shades, legs: [l, r], arms: [l, r] }.
   */
  function playerParts() {
    const player = game.player;
    if (player.parts) return player.parts;
    const result = {
      body: null,
      head: null,
      hair: null,
      shades: null,
      legs: Array.isArray(player.legs) ? player.legs : [],
      arms: Array.isArray(player.arms) ? player.arms : [],
    };
    const children = player.group?.children ?? [];
    for (const child of children) {
      if (!child.geometry) continue;
      const t = child.geometry.type;
      const p = child.position;
      if (
        t === "CapsuleGeometry" &&
        !result.body &&
        Math.abs(p.x) < 0.05 &&
        p.y > 0.9 &&
        p.y < 1.6
      ) {
        result.body = child;
      } else if (t === "SphereGeometry") {
        const params = child.geometry.parameters || {};
        // The hair is built as a half-sphere (thetaLength = PI/2).
        if (params.thetaLength && params.thetaLength < Math.PI - 0.01) {
          if (!result.hair) result.hair = child;
        } else if (!result.head) {
          result.head = child;
        }
      } else if (
        t === "BoxGeometry" &&
        !result.shades &&
        p.y > 1.7 &&
        Math.abs(p.x) < 0.05
      ) {
        const params = child.geometry.parameters || {};
        if (params.width < 0.3 && params.height < 0.1) result.shades = child;
      }
    }
    return result;
  }

  /**
   * Unit vector along the player's camera look direction.
   * Matches Player.update()'s convention: yaw=0 looks toward -Z, positive
   * pitch tilts the look up.
   */
  function cameraForward() {
    const yaw = game.player.cameraYaw ?? 0;
    const pitch = game.player.cameraPitch ?? 0;
    const cosP = Math.cos(pitch);
    return new THREE.Vector3(
      -Math.sin(yaw) * cosP,
      Math.sin(pitch),
      -Math.cos(yaw) * cosP
    ).normalize();
  }

  /**
   * A point `distance` metres in front of the player at GROUND LEVEL (y=0).
   * Use this when spawning ground objects — this is the right default.
   *
   * The camera tilts slightly downward by default, so the literal "in front
   * of camera" point can be UNDERGROUND. We project the look vector onto
   * the horizontal plane and re-normalise, then clamp y to 0 so spawned
   * things sit on the floor and are visible.
   */
  function inFrontOfPlayer(distance = 5) {
    const p = game.player.position;
    const yaw = game.player.cameraYaw ?? 0;
    // Project camera look onto the horizontal plane.
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    return new THREE.Vector3(p.x + fx * distance, 0, p.z + fz * distance);
  }

  /**
   * Same as inFrontOfPlayer, alias for clarity in agent code: "ground in front".
   * Always returns y=0.
   */
  function groundInFront(distance = 5) {
    return inFrontOfPlayer(distance);
  }

  /**
   * Like inFrontOfPlayer but at a specified altitude — for airborne spawns
   * (balloons, flying carpets, UFOs, hovering signs, etc.).
   */
  function skyInFrontOfPlayer(distance = 12, altitude = 20) {
    const p = inFrontOfPlayer(distance);
    p.y = altitude;
    return p;
  }

  /** Ground-level point near the player at angle `theta` (radians) and distance d. */
  function groundAround(theta, distance = 8) {
    const p = game.player.position;
    return new THREE.Vector3(p.x + Math.sin(theta) * distance, 0, p.z + Math.cos(theta) * distance);
  }

  // -----------------------------------------------------------------------
  // Material / color
  // -----------------------------------------------------------------------

  /** Coerce hex/name/THREE.Color/number into a fresh THREE.Color. */
  function color(value) {
    return asColor(value);
  }

  /**
   * MeshLambertMaterial factory.
   *   opts: { transparent, opacity, emissive, emissiveIntensity, side, double }
   * `double: true` is a shortcut for `side: THREE.DoubleSide`.
   */
  function makeMat(c, opts = {}) {
    const init = { color: asColor(c).getHex() };
    if (opts.transparent !== undefined) init.transparent = !!opts.transparent;
    if (opts.opacity !== undefined) {
      init.opacity = Number(opts.opacity);
      if (init.transparent === undefined) init.transparent = init.opacity < 1;
    }
    if (opts.emissive !== undefined) {
      init.emissive = asColor(opts.emissive).getHex();
    }
    if (opts.emissiveIntensity !== undefined) {
      init.emissiveIntensity = Number(opts.emissiveIntensity);
    }
    if (opts.side) init.side = opts.side;
    if (opts.double) init.side = THREE.DoubleSide;
    return new THREE.MeshLambertMaterial(init);
  }

  /** Translucent + metallic standard material — windows, water, glass facades. */
  function makeGlass(tint = 0x88aaff) {
    return new THREE.MeshStandardMaterial({
      color: asColor(tint).getHex(),
      transparent: true,
      opacity: 0.45,
      metalness: 0.7,
      roughness: 0.1,
    });
  }

  /** Emissive Lambert material — neon signs, lava, glowing things. */
  function makeEmissive(c, intensity = 1.0) {
    const hex = asColor(c).getHex();
    return new THREE.MeshLambertMaterial({
      color: hex,
      emissive: hex,
      emissiveIntensity: Number(intensity) || 0,
    });
  }

  /**
   * Recolor a mesh, group, or obstacle wrapper. ALWAYS clones materials
   * first so shared/singleton materials elsewhere in the scene aren't
   * mutated as a side effect.
   */
  function recolor(target, c) {
    if (!target) return false;
    const root = target.mesh ? target.mesh : target;
    if (!root) return false;
    let touched = 0;
    const visit = (obj) => {
      if (obj.material) {
        const isArr = Array.isArray(obj.material);
        const arr = isArr ? obj.material : [obj.material];
        const next = arr.map((m) => {
          if (!m || typeof m.clone !== "function") return m;
          const clone = m.clone();
          if (clone.color) clone.color = asColor(c);
          return clone;
        });
        obj.material = isArr ? next : next[0];
        touched++;
      }
      if (obj.children) for (const ch of obj.children) visit(ch);
    };
    visit(root);
    return touched > 0;
  }

  // -----------------------------------------------------------------------
  // Geometry builders — all return a Mesh (or Group for composites) with
  // shadows already disabled and materials already attached.
  // -----------------------------------------------------------------------

  // Tiny shim so a builder can take an explicit material, falling back to
  // a fresh Lambert tinted with `c`.
  const _matOr = (c, mat) => mat ?? makeMat(c);

  function cube(size, c = 0xffffff, mat) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(size, size, size),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  function box(w, h, d, c = 0xffffff, mat) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), _matOr(c, mat));
    return killShadows(m);
  }

  function sphere(r, c = 0xffffff, segments = 12, mat) {
    const seg = Math.max(4, Math.floor(segments));
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(r, seg, Math.max(4, Math.floor(seg * 0.7))),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  function cylinder(rTop, rBot, h, c = 0xffffff, segments = 10, mat) {
    const m = new THREE.Mesh(
      new THREE.CylinderGeometry(rTop, rBot, h, Math.max(3, Math.floor(segments))),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  function cone(r, h, c = 0xffffff, segments = 8, mat) {
    const m = new THREE.Mesh(
      new THREE.ConeGeometry(r, h, Math.max(3, Math.floor(segments))),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  /** Half-sphere capped at the equator — fits flat against a roof or ground. */
  function dome(r, c = 0xffffff, segments = 16, mat) {
    const seg = Math.max(6, Math.floor(segments));
    const geo = new THREE.SphereGeometry(
      r,
      seg,
      Math.max(4, Math.floor(seg * 0.6)),
      0,
      TAU_C,
      0,
      Math.PI / 2
    );
    const m = new THREE.Mesh(geo, _matOr(c, mat));
    return killShadows(m);
  }

  /**
   * Onion dome (Russian / Indian / Mughal silhouette) built via LatheGeometry
   * by revolving a hand-tuned profile around the Y axis. Returns a Group so
   * the caller can stack additional ornaments (cross, crescent, finial)
   * inside the same anchor.
   */
  function onionDome(r, c = 0xffffff, mat) {
    const m = _matOr(c, mat);
    const g = new THREE.Group();
    // Profile points (x = radius, y = height). Tuned to be wider in the
    // middle, pinched into a slender spire on top — classic onion dome.
    const pts = [
      new THREE.Vector2(0.45 * r, 0),
      new THREE.Vector2(0.55 * r, 0.05 * r),
      new THREE.Vector2(0.80 * r, 0.18 * r),
      new THREE.Vector2(1.00 * r, 0.38 * r),
      new THREE.Vector2(0.95 * r, 0.55 * r),
      new THREE.Vector2(0.75 * r, 0.75 * r),
      new THREE.Vector2(0.45 * r, 0.95 * r),
      new THREE.Vector2(0.20 * r, 1.15 * r),
      new THREE.Vector2(0.10 * r, 1.40 * r),
      new THREE.Vector2(0.03 * r, 1.65 * r),
      new THREE.Vector2(0, 1.80 * r),
    ];
    const lathe = new THREE.LatheGeometry(pts, 16);
    g.add(killShadows(new THREE.Mesh(lathe, m)));
    return g;
  }

  /**
   * Square pyramid. Internally a 4-sided ConeGeometry rotated so flat faces
   * align with the world axes (so adjacent walls / placements line up).
   */
  function pyramid(baseSize, h, c = 0xffffff, mat) {
    // For a square base of side `baseSize` the cone's radius (corner-to-
    // center) is baseSize * sqrt(2) / 2.
    const radius = baseSize * 0.5 * Math.SQRT2;
    const m = new THREE.Mesh(
      new THREE.ConeGeometry(radius, h, 4),
      _matOr(c, mat)
    );
    m.rotation.y = Math.PI / 4;
    return killShadows(m);
  }

  /** Two pillars + a half-torus crown — opening faces -Z. */
  function arch(w, h, thickness, c = 0xffffff, mat) {
    const m = _matOr(c, mat);
    const g = new THREE.Group();
    const pillarH = h * 0.7;
    const pillarR = thickness * 0.5;
    const archR = w * 0.5;
    const cyl = new THREE.CylinderGeometry(pillarR, pillarR, pillarH, 8);
    const L = new THREE.Mesh(cyl, m);
    L.position.set(-archR, pillarH / 2, 0);
    g.add(killShadows(L));
    const R = new THREE.Mesh(cyl, m);
    R.position.set(archR, pillarH / 2, 0);
    g.add(killShadows(R));
    // Half torus in the XY plane gives a perfect arched crown.
    const crown = new THREE.Mesh(
      new THREE.TorusGeometry(archR, pillarR, 6, 16, Math.PI),
      m
    );
    crown.position.y = pillarH;
    g.add(killShadows(crown));
    return g;
  }

  /** Slender cylinder, segments=10. Drop-in for columns, posts, lampposts. */
  function pillar(r, h, c = 0xffffff, mat) {
    const m = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, h, 10),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  /** Pillar + square capital + square base — Greek-temple style. */
  function column(r, h, c = 0xffffff, mat) {
    const m = _matOr(c, mat);
    const g = new THREE.Group();
    const baseH = h * 0.06;
    const capH = h * 0.06;
    const shaftH = h - baseH - capH;
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(r * 2.4, baseH, r * 2.4),
      m
    );
    base.position.y = baseH / 2;
    g.add(killShadows(base));
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.95, r, shaftH, 12),
      m
    );
    shaft.position.y = baseH + shaftH / 2;
    g.add(killShadows(shaft));
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(r * 2.4, capH, r * 2.4),
      m
    );
    cap.position.y = baseH + shaftH + capH / 2;
    g.add(killShadows(cap));
    return g;
  }

  /** Vertical slab oriented in the XY plane (thickness along Z). */
  function wall(w, h, thickness, c = 0xffffff, mat) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, thickness),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  /** Horizontal slab — floor/ceiling/platform (thickness along Y). */
  function slab(w, d, thickness, c = 0xffffff, mat) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(w, thickness, d),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  /** Thin floor slab — shorthand for `slab(w, d, 0.1, ...)`. */
  function floor(w, d, c = 0xffffff, mat) {
    return slab(w, d, 0.1, c, mat);
  }

  /** Tall slender tower with a balcony ring + onionDome on top. */
  function minaret(r = 0.6, h = 12, c = 0xffffff, mat) {
    const m = _matOr(c, mat);
    const g = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 1.3, r * 1.6, h * 0.08, 12),
      m
    );
    base.position.y = h * 0.04;
    g.add(killShadows(base));
    const tower = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r * 1.2, h * 0.72, 12),
      m
    );
    tower.position.y = h * 0.08 + h * 0.36;
    g.add(killShadows(tower));
    const balcony = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 1.5, r * 1.5, h * 0.04, 16),
      m
    );
    balcony.position.y = h * 0.82;
    g.add(killShadows(balcony));
    const upper = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.7, r * 0.9, h * 0.08, 10),
      m
    );
    upper.position.y = h * 0.9;
    g.add(killShadows(upper));
    const od = onionDome(r * 1.0, c, m);
    od.position.y = h * 0.94;
    g.add(od);
    return g;
  }

  /**
   * Islamic crescent on a small stem — drop atop a dome to crown a mosque.
   * Built from a partial torus (270° arc) and a tiny mounting cylinder.
   */
  function crescent(r = 1, c = 0xffd700, mat) {
    const m = _matOr(c, mat);
    const g = new THREE.Group();
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.08, r * 0.08, r * 1.4, 6),
      m
    );
    stem.position.y = r * 0.7;
    g.add(killShadows(stem));
    // ~1.3π arc gives a thick crescent with a recognizable opening.
    const moon = new THREE.Mesh(
      new THREE.TorusGeometry(r * 0.7, r * 0.14, 6, 18, Math.PI * 1.3),
      m
    );
    moon.position.y = r * 1.4 + r * 0.7;
    // Default torus arc starts at +X and sweeps CCW; rotate so the gap
    // points up-and-right (a recognizable horns-up moon).
    moon.rotation.z = Math.PI * 0.85;
    g.add(killShadows(moon));
    return g;
  }

  function disc(r, c = 0xffffff, segments = 16, mat) {
    const m = new THREE.Mesh(
      new THREE.CircleGeometry(r, Math.max(3, Math.floor(segments))),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  function torus(r, tube, c = 0xffffff, radialSegs = 8, tubularSegs = 16, mat) {
    const m = new THREE.Mesh(
      new THREE.TorusGeometry(
        r,
        tube,
        Math.max(3, Math.floor(radialSegs)),
        Math.max(3, Math.floor(tubularSegs))
      ),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  /**
   * Render text to a 2D canvas, wrap it in a CanvasTexture, and stretch a
   * PlaneGeometry to fit. Cheaper than loading a typeface for TextGeometry
   * and works without any external assets.
   *
   * opts: { fontSize, color, bg, fontFamily, fontWeight,
   *         padding, height, width, shadow, shadowColor, shadowBlur,
   *         doubleSided }
   */
  function text3D(str, opts = {}) {
    const fontSize = opts.fontSize ?? 96;
    const colorStr = opts.color ?? "#ffffff";
    const bg = opts.bg ?? "transparent";
    const fontFamily = opts.fontFamily ?? "Orbitron, Arial, sans-serif";
    const fontWeight = opts.fontWeight ?? "900";
    const padding = opts.padding ?? 24;
    const font = `${fontWeight} ${fontSize}px ${fontFamily}`;

    const text = String(str ?? "");
    const measureCanvas = document.createElement("canvas");
    const measureCtx = measureCanvas.getContext("2d");
    measureCtx.font = font;
    const metrics = measureCtx.measureText(text || " ");
    const textW = Math.max(32, Math.ceil(metrics.width));
    const w = textW + padding * 2;
    const h = Math.ceil(fontSize * 1.4) + padding;

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (bg && bg !== "transparent") {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    } else {
      ctx.clearRect(0, 0, w, h);
    }
    ctx.font = font;
    ctx.fillStyle = colorStr;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    if (opts.shadow !== false) {
      ctx.shadowColor = opts.shadowColor ?? "rgba(0,0,0,0.55)";
      ctx.shadowBlur = opts.shadowBlur ?? 8;
      ctx.shadowOffsetY = 2;
    }
    ctx.fillText(text, w / 2, h / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;

    const aspect = w / h;
    const planeH = opts.height ?? 2;
    const planeW = opts.width ?? planeH * aspect;

    const geo = new THREE.PlaneGeometry(planeW, planeH);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      side: opts.doubleSided === false ? THREE.FrontSide : THREE.DoubleSide,
      toneMapped: false,
    });
    return killShadows(new THREE.Mesh(geo, mat));
  }

  // ---- Extra primitives (bonus, not in the strict spec) ----

  function ring(rInner, rOuter, c = 0xffffff, segments = 24, mat) {
    const m = new THREE.Mesh(
      new THREE.RingGeometry(rInner, rOuter, Math.max(6, Math.floor(segments))),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  function plane(w, h, c = 0xffffff, mat) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), _matOr(c, mat));
    return killShadows(m);
  }

  function capsule(r, length, c = 0xffffff, mat) {
    const m = new THREE.Mesh(
      new THREE.CapsuleGeometry(r, length, 4, 8),
      _matOr(c, mat)
    );
    return killShadows(m);
  }

  // ---- Composite shorthands ----

  /** Cylinder trunk + sphere foliage — quick generic tree. */
  function tree(h = 4, trunkColor = 0x6b4a2b, leafColor = 0x2dbf6c) {
    const g = new THREE.Group();
    const trunk = cylinder(h * 0.08, h * 0.1, h * 0.6, trunkColor, 6);
    trunk.position.y = h * 0.3;
    g.add(trunk);
    const foliage = sphere(h * 0.4, leafColor, 10);
    foliage.position.y = h * 0.75;
    g.add(foliage);
    return g;
  }

  /** Box body + pyramid roof — quick cottage / shack. */
  function house(
    w = 4,
    h = 3,
    d = 4,
    wallColor = 0xfff2c2,
    roofColor = 0xff5fa2
  ) {
    const g = new THREE.Group();
    const body = box(w, h, d, wallColor);
    body.position.y = h / 2;
    g.add(body);
    const roof = pyramid(Math.max(w, d) * 1.05, h * 0.5, roofColor);
    roof.position.y = h + (h * 0.5) / 2;
    g.add(roof);
    return g;
  }

  /** Wrap any number of meshes into a single Group. */
  function groupOf(...children) {
    const g = new THREE.Group();
    for (const c of children) if (c) g.add(c);
    return g;
  }

  // -----------------------------------------------------------------------
  // Placement / composition
  // -----------------------------------------------------------------------

  /** Set obj.position + obj.rotation.y in one call. Returns obj. */
  function place(obj, x, y, z, headingY = 0) {
    if (!obj) return obj;
    obj.position.set(x, y, z);
    obj.rotation.y = headingY;
    return obj;
  }

  /**
   * Place `obj` at the player's position offset by world-space (dx, dy, dz).
   * dy defaults to 0 (ground level) — pass a positive value to lift the object.
   */
  function placeNearPlayer(obj, dx = 0, dy = 0, dz = -5) {
    if (!obj) return obj;
    const p = game.player.position;
    obj.position.set(p.x + dx, dy, p.z + dz);
    return obj;
  }

  /**
   * Place `obj` at the player's foot position plus an OFFSET in the direction
   * the player is currently facing. `forward` is positive metres ahead of
   * the player, `right` is positive metres to the player's right (camera
   * relative), `up` is positive metres above the ground. Useful for spawns
   * that should appear in the player's line of sight regardless of yaw.
   */
  function placeFacing(obj, forward = 5, right = 0, up = 0) {
    if (!obj) return obj;
    const p = game.player.position;
    const yaw = game.player.cameraYaw ?? 0;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = -fz;
    const rz = fx;
    obj.position.set(p.x + fx * forward + rx * right, up, p.z + fz * forward + rz * right);
    return obj;
  }

  /**
   * Add `obj` to the scene and record it in the capped `_recentAdditions`
   * queue so later prompts can find it via `lastSpawned()` /
   * `recentlyAdded(n)`. The oldest entry is dropped once we exceed
   * MAX_RECENT_ADDITIONS (50).
   */
  function addToScene(obj) {
    if (!obj) return obj;
    game.scene.add(obj);
    _recentAdditions.push(obj);
    if (_recentAdditions.length > MAX_RECENT_ADDITIONS) {
      _recentAdditions.shift();
    }
    return obj;
  }

  /**
   * Remove `obj` from the scene and from `_recentAdditions` (if present),
   * so the "what did I just spawn?" accessors don't return stale refs.
   */
  function removeFromScene(obj) {
    if (!obj) return obj;
    game.scene.remove(obj);
    const idx = _recentAdditions.indexOf(obj);
    if (idx !== -1) _recentAdditions.splice(idx, 1);
    return obj;
  }

  function scaleObj(obj, s) {
    if (obj) obj.scale.setScalar(Number(s) || 1);
    return obj;
  }

  // -----------------------------------------------------------------------
  // Effects shortcuts
  // -----------------------------------------------------------------------

  /** Multiple confetti bursts at `at` (defaults to player position). */
  function confetti(at, c = 0xff3ea5, bursts = 3) {
    if (typeof game.particles?.emitConfetti !== "function") return false;
    const pos = asVec3(at, game.player.position);
    const hex = asColor(c).getHex();
    const n = Math.max(1, Math.min(20, Math.floor(bursts)));
    for (let i = 0; i < n; i++) game.particles.emitConfetti(pos, hex);
    return true;
  }

  /** Spark impact burst. */
  function impact(at, c = 0xffaa55, count = 10) {
    if (typeof game.particles?.emitImpact !== "function") return false;
    const pos = asVec3(at, game.player.position);
    const hex = asColor(c).getHex();
    game.particles.emitImpact(pos, hex, Math.max(1, Math.min(80, Math.floor(count))));
    return true;
  }

  /** Show a HUD toast. */
  function toast(msg) {
    game.ui?.toast?.(String(msg ?? ""));
    return true;
  }

  /** Add cash and refresh the HUD. Returns the new total. */
  function cash(amount) {
    const amt = Math.floor(Number(amount) || 0);
    game.cash = (game.cash || 0) + amt;
    game.ui?.setCash?.(game.cash);
    return game.cash;
  }

  // -----------------------------------------------------------------------
  // Mutation helpers (the world-mutating side of the API).
  // -----------------------------------------------------------------------

  function setSky({ horizon, mid, top, sun } = {}) {
    const sky = game.world?.sky;
    if (!sky?.material?.uniforms) return false;
    const u = sky.material.uniforms;
    if (horizon !== undefined && u.horizonColor) {
      u.horizonColor.value.set(asColor(horizon).getHex());
    }
    if (mid !== undefined && u.midColor) {
      u.midColor.value.set(asColor(mid).getHex());
    }
    if (top !== undefined && u.topColor) {
      u.topColor.value.set(asColor(top).getHex());
    }
    if (sun !== undefined && u.sunColor) {
      u.sunColor.value.set(asColor(sun).getHex());
    }
    return true;
  }

  function setOcean({ color1, color2 } = {}) {
    const ocean = game.world?.ocean;
    if (!ocean?.material?.uniforms) return false;
    const u = ocean.material.uniforms;
    if (color1 !== undefined && u.uColor1) {
      u.uColor1.value.set(asColor(color1).getHex());
    }
    if (color2 !== undefined && u.uColor2) {
      u.uColor2.value.set(asColor(color2).getHex());
    }
    return true;
  }

  function setFog({ color: fc, density } = {}) {
    const fog = game.scene?.fog;
    if (!fog) return false;
    if (fc !== undefined && fog.color) fog.color.set(asColor(fc).getHex());
    if (density !== undefined && typeof fog.density === "number") {
      fog.density = Math.max(0, Math.min(0.05, Number(density)));
    }
    return true;
  }

  function freezeTraffic(on = true) {
    game._trafficFrozen = !!on;
    return game._trafficFrozen;
  }

  function teleport({ x, y, z } = {}) {
    const p = game.player;
    const xx = x === undefined ? p.position.x : Number(x);
    const yy = y === undefined ? p.position.y : Number(y);
    const zz = z === undefined ? p.position.z : Number(z);
    p.position.set(xx, yy, zz);
    p.velocity?.set?.(0, 0, 0);
    p.group?.position?.copy(p.position);
    // Drag the driven vehicle along so the camera doesn't snap.
    if (game.mode === "drive" && game.drivingVehicle) {
      const v = game.drivingVehicle;
      v.position.set(xx, Math.max(0.5, yy), zz);
      v.velocity?.set?.(0, 0, 0);
      v.speed = 0;
      v.group?.position?.copy(v.position);
    }
    return { x: xx, y: yy, z: zz };
  }

  function setPlayerScale(s) {
    const v = Math.max(0.1, Math.min(20, Number(s) || 1));
    game.player.group.scale.setScalar(v);
    return v;
  }

  /** Snap the time-of-day to a specific hour in [0, 24). */
  function setHour(hour) {
    const h = Math.max(0, Math.min(23.999, Number(hour) || 0));
    game.timeOfDay = h;
    return h;
  }

  // -----------------------------------------------------------------------
  // Bulk iterators — useful when "do this to every X" is the right verb.
  // -----------------------------------------------------------------------

  function eachBuilding(fn) {
    const obs = game.world?.obstacles ?? [];
    let n = 0;
    for (let i = 0; i < obs.length; i++) {
      try {
        fn(obs[i], i);
        n++;
      } catch (_) {}
    }
    return n;
  }

  function eachVehicle(fn) {
    const arr = (game.vehicles || []).concat(game.traffic || []);
    let n = 0;
    for (let i = 0; i < arr.length; i++) {
      try {
        fn(arr[i], i);
        n++;
      } catch (_) {}
    }
    return n;
  }

  function eachPedestrian(fn) {
    const arr = game.pedestrians?.peds ?? [];
    let n = 0;
    for (let i = 0; i < arr.length; i++) {
      try {
        fn(arr[i], i);
        n++;
      } catch (_) {}
    }
    return n;
  }

  function eachDino(fn) {
    const ground = game.dinos?.dinos ?? [];
    const fliers = game.dinos?.fliers ?? [];
    let n = 0;
    for (let i = 0; i < ground.length; i++) {
      try {
        fn(ground[i], i, false);
        n++;
      } catch (_) {}
    }
    for (let i = 0; i < fliers.length; i++) {
      try {
        fn(fliers[i], i, true);
        n++;
      } catch (_) {}
    }
    return n;
  }

  // -----------------------------------------------------------------------
  // Small math / utility primitives — duplicated from utils.js so the
  // sandboxed `run_code` body can reach them through `helpers.` without
  // having to import.
  // -----------------------------------------------------------------------

  const random = (min = 0, max = 1) => Math.random() * (max - min) + min;
  const randInt = (min, max) => Math.floor(random(min, max + 1));
  const pickFrom = (arr) =>
    arr && arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined;
  const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const lerpN = (a, b, t) => a + (b - a) * t;
  const degrees = (rad) => (rad * 180) / Math.PI;
  const radians = (deg) => (deg * Math.PI) / 180;
  const vec3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
  const vec2 = (x = 0, y = 0) => new THREE.Vector2(x, y);
  /** Random hex color picked from the saturated 0..1 hue space. */
  const randomColor = () => {
    const c = new THREE.Color();
    c.setHSL(Math.random(), 0.7, 0.55);
    return c.getHex();
  };

  // -----------------------------------------------------------------------
  // Animation & behavior — per-frame closures, registered in `_animators`
  // and driven by `_tickAnimators(dt)` from the main game loop.
  //
  // All convenience animators (spin / bob / wander / orbit / follow /
  // chase / lookAt / float / gravity) wrap `animate(...)` and:
  //   - return null + warn if `obj` is missing,
  //   - auto-cancel on the next tick if `obj` was removed from the scene,
  //   - pre-allocate any internal Vector3s outside the per-frame closure.
  // -----------------------------------------------------------------------

  /**
   * Register a per-frame callback.
   *   fn(dt, elapsed): seconds-since-last-tick + seconds-since-registration.
   *   opts.ttl: lifetime in seconds before auto-removal (default Infinity).
   *   opts.name: optional label, shown if the animator throws.
   *
   * Returns a string id that can be passed to `cancel(id)`, or null if fn
   * isn't a function. Hard-capped at MAX_ANIMATORS (200) — when exceeded,
   * the OLDEST animator is dropped.
   */
  function animate(fn, opts = {}) {
    if (typeof fn !== "function") {
      console.warn("helpers.animate requires a function");
      return null;
    }
    const id = `anim_${++_animatorIdCounter}`;
    const ttl =
      Number.isFinite(opts.ttl) && opts.ttl > 0 ? opts.ttl : Infinity;
    const name = opts.name ? String(opts.name) : null;
    _animators.set(id, { fn, elapsed: 0, ttl, name });
    while (_animators.size > MAX_ANIMATORS) {
      const oldestKey = _animators.keys().next().value;
      if (oldestKey === undefined) break;
      _animators.delete(oldestKey);
    }
    return id;
  }

  /** Remove a single animator by id. Returns whether it existed. */
  function cancel(id) {
    if (id == null) return false;
    return _animators.delete(id);
  }

  /** Remove every animator. Returns how many were removed. */
  function cancelAll() {
    const n = _animators.size;
    _animators.clear();
    return n;
  }

  /** Number of currently-registered animators (for debugging). */
  function activeAnimators() {
    return _animators.size;
  }

  /**
   * Tick every animator by `dt` seconds. The parent agent wires this into
   * the per-frame update — see game.js. Errors from individual animators
   * are caught and the offending animator is removed so a single buggy
   * closure can't crash the game loop.
   */
  function _tickAnimators(dt) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    _accumulatedTime += dt;
    for (const [id, entry] of _animators) {
      entry.elapsed += dt;
      try {
        entry.fn(dt, entry.elapsed);
      } catch (err) {
        console.warn(
          `animator ${entry.name || id} threw, removing:`,
          err
        );
        _animators.delete(id);
        continue;
      }
      if (entry.ttl !== Infinity && entry.elapsed >= entry.ttl) {
        _animators.delete(id);
      }
    }
  }

  // ---- Convenience animators -------------------------------------------

  /**
   * Spin `obj` around an axis at `speed` rad/sec.
   *   opts: { axis: 'x'|'y'|'z' (default 'y'), speed (default 1), ttl }
   */
  function spin(obj, opts = {}) {
    if (!obj) {
      console.warn("helpers.spin: obj is required");
      return null;
    }
    const axis = opts.axis === "x" || opts.axis === "z" ? opts.axis : "y";
    const speed = Number.isFinite(opts.speed) ? opts.speed : 1;
    let myId = null;
    myId = animate(
      (dt) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        obj.rotation[axis] += speed * dt;
      },
      { ttl: opts.ttl, name: "spin" }
    );
    return myId;
  }

  /**
   * Sine-driven up/down bob in Y.
   *   opts: { amplitude m (default 0.5), period s (default 1.5), ttl, baseY }
   * If baseY is omitted, captures obj.position.y at registration time.
   */
  function bob(obj, opts = {}) {
    if (!obj) {
      console.warn("helpers.bob: obj is required");
      return null;
    }
    const amplitude = Number.isFinite(opts.amplitude) ? opts.amplitude : 0.5;
    const period =
      Number.isFinite(opts.period) && opts.period > 0 ? opts.period : 1.5;
    const baseY = Number.isFinite(opts.baseY) ? opts.baseY : obj.position.y;
    const omega = TAU_C / period;
    let myId = null;
    myId = animate(
      (_dt, elapsed) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        obj.position.y = baseY + amplitude * Math.sin(omega * elapsed);
      },
      { ttl: opts.ttl, name: "bob" }
    );
    return myId;
  }

  /**
   * Random-walk on the ground plane. Picks a new target every `interval`
   * seconds (or whenever within 0.5 m of the current target) inside a
   * `radius`-metre disc around `center` (defaults to the obj's initial
   * x/z). Smoothly turns obj.rotation.y so local -Z faces direction of
   * travel.
   *   opts: { speed m/s (default 1.5), radius m (default 25),
   *           interval s (default 4), center: {x,z}, ttl }
   */
  function wander(obj, opts = {}) {
    if (!obj) {
      console.warn("helpers.wander: obj is required");
      return null;
    }
    const speed = Number.isFinite(opts.speed) ? opts.speed : 1.5;
    const radius = Number.isFinite(opts.radius) ? opts.radius : 25;
    const interval =
      Number.isFinite(opts.interval) && opts.interval > 0
        ? opts.interval
        : 4;
    const cx =
      opts.center && Number.isFinite(opts.center.x)
        ? Number(opts.center.x)
        : obj.position.x;
    const cz =
      opts.center && Number.isFinite(opts.center.z)
        ? Number(opts.center.z)
        : obj.position.z;
    const target = { x: obj.position.x, z: obj.position.z };
    let timeSinceLastPick = 0;
    const pickTarget = () => {
      const angle = Math.random() * TAU_C;
      // sqrt → uniform distribution over the disc area.
      const r = Math.sqrt(Math.random()) * radius;
      target.x = cx + Math.cos(angle) * r;
      target.z = cz + Math.sin(angle) * r;
      timeSinceLastPick = 0;
    };
    pickTarget();
    let myId = null;
    myId = animate(
      (dt) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        timeSinceLastPick += dt;
        let dx = target.x - obj.position.x;
        let dz = target.z - obj.position.z;
        let dist = Math.hypot(dx, dz);
        if (dist < 0.5 || timeSinceLastPick >= interval) {
          pickTarget();
          dx = target.x - obj.position.x;
          dz = target.z - obj.position.z;
          dist = Math.hypot(dx, dz);
        }
        if (dist <= 1e-6) return;
        const nx = dx / dist;
        const nz = dz / dist;
        obj.position.x += nx * speed * dt;
        obj.position.z += nz * speed * dt;
        const wantYaw = Math.atan2(-nx, -nz);
        let dy = wantYaw - obj.rotation.y;
        while (dy > PI_C) dy -= TAU_C;
        while (dy < -PI_C) dy += TAU_C;
        obj.rotation.y += dy * Math.min(1, dt * 4);
      },
      { ttl: opts.ttl, name: "wander" }
    );
    return myId;
  }

  /**
   * Circular orbit around `center` ({x, z}) in the XZ plane. Sets
   * obj.rotation.y so local -Z points along the tangent (direction of
   * motion).
   *   opts: { radius m (default 10), speed m/s (default 5),
   *           altitude m (default obj.position.y),
   *           startAngle rad (default 0), ttl }
   */
  function orbit(obj, center, opts = {}) {
    if (!obj) {
      console.warn("helpers.orbit: obj is required");
      return null;
    }
    const radius = Number.isFinite(opts.radius) ? opts.radius : 10;
    const speed = Number.isFinite(opts.speed) ? opts.speed : 5;
    const altitude = Number.isFinite(opts.altitude)
      ? opts.altitude
      : obj.position.y;
    const startAngle = Number.isFinite(opts.startAngle)
      ? opts.startAngle
      : 0;
    const cx = Number(center?.x) || 0;
    const cz = Number(center?.z) || 0;
    const angularVel = speed / Math.max(0.0001, radius);
    let myId = null;
    myId = animate(
      (_dt, elapsed) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        const a = startAngle + angularVel * elapsed;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        obj.position.x = cx + cosA * radius;
        obj.position.z = cz + sinA * radius;
        obj.position.y = altitude;
        // Tangent direction = (-sinA, cosA). Want local -Z to face it.
        obj.rotation.y = Math.atan2(sinA, -cosA);
      },
      { ttl: opts.ttl, name: "orbit" }
    );
    return myId;
  }

  // Shared target-reader used by follow / lookAt. Writes into `out`.
  // Accepts: Object3D, THREE.Vector3, or a plain {x,y,z} / {x,z} object.
  // Returns true on success.
  const _readTargetXYZ = (target, out, defaultY = 0) => {
    if (!target) return false;
    if (target.position && target.position.isVector3) {
      out.copy(target.position);
      return true;
    }
    if (target.isVector3) {
      out.copy(target);
      return true;
    }
    if (typeof target === "object") {
      out.set(
        Number(target.x) || 0,
        Number.isFinite(target.y) ? Number(target.y) : defaultY,
        Number(target.z) || 0
      );
      return true;
    }
    return false;
  };

  /**
   * Move `obj` toward `target` at `speed` m/s, stopping within `stopWithin`
   * metres. `target` may be an Object3D, a Vector3, or a plain {x,y,z}.
   * Updates obj.rotation.y so local -Z faces the target.
   *   opts: { speed m/s (default 3), stopWithin m (default 0.5), ttl }
   */
  function follow(obj, target, opts = {}) {
    if (!obj) {
      console.warn("helpers.follow: obj is required");
      return null;
    }
    const speed = Number.isFinite(opts.speed) ? opts.speed : 3;
    const stopWithin = Number.isFinite(opts.stopWithin)
      ? opts.stopWithin
      : 0.5;
    const tmp = new THREE.Vector3();
    let myId = null;
    myId = animate(
      (dt) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        if (!_readTargetXYZ(target, tmp)) return;
        const dx = tmp.x - obj.position.x;
        const dz = tmp.z - obj.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= stopWithin) return;
        const inv = 1 / Math.max(1e-6, dist);
        const nx = dx * inv;
        const nz = dz * inv;
        const step = Math.min(speed * dt, dist - stopWithin * 0.5);
        obj.position.x += nx * step;
        obj.position.z += nz * step;
        obj.rotation.y = Math.atan2(-nx, -nz);
      },
      { ttl: opts.ttl, name: "follow" }
    );
    return myId;
  }

  /** Alias for follow(obj, player, ...) with chasey defaults (4 m/s, 1.5 m). */
  function chase(obj, player = game.player, opts = {}) {
    return follow(obj, player, {
      speed: Number.isFinite(opts.speed) ? opts.speed : 4,
      stopWithin: Number.isFinite(opts.stopWithin) ? opts.stopWithin : 1.5,
      ttl: opts.ttl,
    });
  }

  /**
   * Continuously orient obj.rotation.y so its local -Z points toward
   * `target` (Object3D, Vector3, or {x,z}). Smoothed by `lambda` per second.
   *   opts: { ttl, lambda (default 6) }
   */
  function lookAt(obj, target, opts = {}) {
    if (!obj) {
      console.warn("helpers.lookAt: obj is required");
      return null;
    }
    const lambda =
      Number.isFinite(opts.lambda) && opts.lambda > 0 ? opts.lambda : 6;
    const tmp = new THREE.Vector3();
    let myId = null;
    myId = animate(
      (dt) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        if (!_readTargetXYZ(target, tmp)) return;
        const dx = tmp.x - obj.position.x;
        const dz = tmp.z - obj.position.z;
        if (dx * dx + dz * dz < 1e-6) return;
        const wantYaw = Math.atan2(-dx, -dz);
        let dy = wantYaw - obj.rotation.y;
        while (dy > PI_C) dy -= TAU_C;
        while (dy < -PI_C) dy += TAU_C;
        obj.rotation.y += dy * Math.min(1, dt * lambda);
      },
      { ttl: opts.ttl, name: "lookAt" }
    );
    return myId;
  }

  /**
   * Slow horizontal drift with a gentle vertical bob — balloons, lanterns,
   * floating signs. Drift heading meanders every few seconds.
   *   opts: { speed m/s (default 0.6), bobAmp m (default 0.4),
   *           bobPeriod s (default 3), ttl }
   */
  function float(obj, opts = {}) {
    if (!obj) {
      console.warn("helpers.float: obj is required");
      return null;
    }
    const speed = Number.isFinite(opts.speed) ? opts.speed : 0.6;
    const bobAmp = Number.isFinite(opts.bobAmp) ? opts.bobAmp : 0.4;
    const bobPeriod =
      Number.isFinite(opts.bobPeriod) && opts.bobPeriod > 0
        ? opts.bobPeriod
        : 3;
    const baseY = obj.position.y;
    const omega = TAU_C / bobPeriod;
    let driftAngle = Math.random() * TAU_C;
    let nextChangeAt = 2 + Math.random() * 4;
    let myId = null;
    myId = animate(
      (dt, elapsed) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        if (elapsed >= nextChangeAt) {
          driftAngle += (Math.random() - 0.5) * 1.5;
          nextChangeAt = elapsed + 2 + Math.random() * 4;
        }
        obj.position.x += Math.cos(driftAngle) * speed * dt;
        obj.position.z += Math.sin(driftAngle) * speed * dt;
        obj.position.y = baseY + bobAmp * Math.sin(omega * elapsed);
      },
      { ttl: opts.ttl, name: "float" }
    );
    return myId;
  }

  /**
   * Apply downward acceleration to `obj`. Stops at y=0; optionally bounces
   * with `bounce` coefficient until energy is too low to keep going.
   *   opts: { g m/s² (default 18), y0 m (default obj.position.y),
   *           bounce 0..1 (default 0), ttl }
   */
  function gravity(obj, opts = {}) {
    if (!obj) {
      console.warn("helpers.gravity: obj is required");
      return null;
    }
    const g = Number.isFinite(opts.g) ? opts.g : 18;
    const y0 = Number.isFinite(opts.y0) ? opts.y0 : obj.position.y;
    const bounce = Number.isFinite(opts.bounce)
      ? Math.max(0, Math.min(1, opts.bounce))
      : 0;
    obj.position.y = y0;
    let vy = 0;
    let myId = null;
    myId = animate(
      (dt) => {
        if (!obj.parent) {
          cancel(myId);
          return;
        }
        vy -= g * dt;
        obj.position.y += vy * dt;
        if (obj.position.y <= 0) {
          obj.position.y = 0;
          if (bounce > 0 && Math.abs(vy) > 0.5) {
            vy = -vy * bounce;
          } else {
            vy = 0;
            cancel(myId);
          }
        }
      },
      { ttl: opts.ttl, name: "gravity" }
    );
    return myId;
  }

  // -----------------------------------------------------------------------
  // Object discovery & tagging — let later prompts find what earlier
  // prompts created. The `tag` registry is the agent's memory: when the
  // agent spawns "the lion", it should `tag(lion, 'lion')` so later prompts
  // can `findByTag('lion')`.
  // -----------------------------------------------------------------------

  /** Attach `tagName` to obj.userData.tags + register in the tag bucket. */
  function tag(obj, tagName) {
    if (!obj) return obj;
    if (tagName == null || tagName === "") return obj;
    const name = String(tagName);
    if (!obj.userData) obj.userData = {};
    const existing = Array.isArray(obj.userData.tags)
      ? obj.userData.tags
      : [];
    obj.userData.tags = existing.includes(name)
      ? existing
      : [...existing, name];
    let bucket = _tagged.get(name);
    if (!bucket) {
      bucket = [];
      _tagged.set(name, bucket);
    }
    if (!bucket.includes(obj)) bucket.push(obj);
    return obj;
  }

  /** Remove `tagName` from `obj.userData.tags` and the registry bucket. */
  function untag(obj, tagName) {
    if (!obj) return obj;
    if (tagName == null || tagName === "") return obj;
    const name = String(tagName);
    if (Array.isArray(obj.userData?.tags)) {
      obj.userData.tags = obj.userData.tags.filter((t) => t !== name);
    }
    const bucket = _tagged.get(name);
    if (bucket) {
      const filtered = bucket.filter((o) => o !== obj);
      if (filtered.length) _tagged.set(name, filtered);
      else _tagged.delete(name);
    }
    return obj;
  }

  /** First object tagged with `tagName` that is still in the scene, or null. */
  function findByTag(tagName) {
    if (tagName == null || tagName === "") return null;
    const bucket = _tagged.get(String(tagName));
    if (!bucket) return null;
    for (const o of bucket) {
      if (o && o.parent) return o;
    }
    return null;
  }

  /**
   * All objects tagged with `tagName` that are still in the scene. Also
   * prunes the bucket of any entries whose `.parent` is now null.
   */
  function allTagged(tagName) {
    if (tagName == null || tagName === "") return [];
    const name = String(tagName);
    const bucket = _tagged.get(name);
    if (!bucket) return [];
    const filtered = bucket.filter((o) => o && o.parent);
    if (filtered.length !== bucket.length) {
      if (filtered.length) _tagged.set(name, filtered);
      else _tagged.delete(name);
    }
    return filtered.slice();
  }

  /**
   * Drop the entire bucket for `tagName` and strip the tag from each
   * affected object's userData. Returns the count of objects untagged.
   */
  function clearTag(tagName) {
    if (tagName == null || tagName === "") return 0;
    const name = String(tagName);
    const bucket = _tagged.get(name);
    if (!bucket) return 0;
    const count = bucket.length;
    for (const o of bucket) {
      if (Array.isArray(o?.userData?.tags)) {
        o.userData.tags = o.userData.tags.filter((t) => t !== name);
      }
    }
    _tagged.delete(name);
    return count;
  }

  /** Read the tags attached to `obj` (returns a fresh array). */
  function tags(obj) {
    if (!obj) return [];
    return Array.isArray(obj.userData?.tags)
      ? obj.userData.tags.slice()
      : [];
  }

  /** Most recently added (via addToScene) object that is still in the scene. */
  function lastSpawned() {
    for (let i = _recentAdditions.length - 1; i >= 0; i--) {
      const o = _recentAdditions[i];
      if (o && o.parent) return o;
    }
    return null;
  }

  /**
   * Last N objects added via addToScene that are still in the scene, in
   * chronological order (oldest first, newest last). Defaults to 10.
   */
  function recentlyAdded(n = 10) {
    const want = Math.max(0, Math.floor(Number(n) || 0));
    if (!want) return [];
    const out = [];
    for (
      let i = _recentAdditions.length - 1;
      i >= 0 && out.length < want;
      i--
    ) {
      const o = _recentAdditions[i];
      if (o && o.parent) out.push(o);
    }
    return out.reverse();
  }

  /**
   * Find the deepest descendant of `game.scene` whose .name matches.
   * Returns null when nothing matches. Uses Three.js's recursive search.
   */
  function findByName(name) {
    if (name == null || name === "") return null;
    return game.scene.getObjectByName(String(name)) || null;
  }

  /**
   * Call `cb(child)` for every TOP-LEVEL child of game.scene. Iterates over
   * a snapshot so the callback may safely mutate the scene mid-walk.
   */
  function eachInScene(cb) {
    if (typeof cb !== "function") return;
    const kids = game.scene?.children;
    if (!kids) return;
    const snapshot = kids.slice();
    for (const child of snapshot) {
      try {
        cb(child);
      } catch (_) {}
    }
  }

  // -----------------------------------------------------------------------
  // AI NPC brains — forwarders into game.brainSystem (the NPC brain engine).
  //
  // A "brain" is a periodically-LLM-driven decider that picks an intent
  // (idle / wander / walk_to / follow_player / flee_player / dance /
  // observe / chase_target / sit / jump) for an Object3D every ~20 s.
  // Between brain ticks, the game procedurally executes the current intent.
  //
  // The Game instance owns the BrainSystem singleton and exposes it as
  // `game.brainSystem`; these helpers are thin forwarders so `run_code`
  // bodies don't have to reach into game internals.
  // -----------------------------------------------------------------------

  /**
   * Attach an AI brain to `obj`. The brain assumes `obj.position` is the
   * NPC's feet position and that `obj` is the top-level Object3D for the
   * entity (call this on the GROUP, not on a leaf mesh).
   *
   *   info: {
   *     name?:        friendly display name (defaults pleasantly),
   *     personality?: free-form 1-line description,
   *     kind?:        category label ("alien" | "lion" | "robot" | ...),
   *     intent?:      initial intent (default "idle"),
   *     speed?:       walking speed m/s (default 1.4)
   *   }
   *
   * Returns the brain record from the BrainSystem (opaque handle), or null
   * if obj is missing / the BrainSystem hasn't been wired up yet.
   */
  function makeIntelligent(obj, info = {}) {
    if (!obj) return null;
    if (!game.brainSystem) {
      console.warn("makeIntelligent: game.brainSystem not initialised yet");
      return null;
    }
    return game.brainSystem.addBrain(obj, info);
  }

  /**
   * Detach the AI brain (if any) previously attached to `obj`. Returns
   * true if a brain was removed, false otherwise.
   */
  function unmakeIntelligent(obj) {
    if (!obj || !game.brainSystem) return false;
    return game.brainSystem.removeBrain(obj);
  }

  // -----------------------------------------------------------------------
  // Returned helper dictionary
  // -----------------------------------------------------------------------

  return {
    // World queries
    nearestBuilding,
    buildingsWithin,
    nearestVehicle,
    nearestDino,
    playerPos,
    playerParts,
    cameraForward,
    inFrontOfPlayer,
    groundInFront,
    skyInFrontOfPlayer,
    groundAround,

    // Material / color
    color,
    makeMat,
    makeGlass,
    makeEmissive,
    recolor,

    // Geometry builders
    cube,
    box,
    sphere,
    cylinder,
    cone,
    dome,
    onionDome,
    pyramid,
    arch,
    pillar,
    column,
    wall,
    slab,
    floor,
    minaret,
    crescent,
    disc,
    torus,
    text3D,

    // Extras (still builders)
    ring,
    plane,
    capsule,
    tree,
    house,
    groupOf,

    // Placement / composition
    place,
    placeNearPlayer,
    placeFacing,
    addToScene,
    removeFromScene,
    scale: scaleObj,

    // Effects shortcuts
    confetti,
    impact,
    toast,
    cash,

    // Mutation helpers
    setSky,
    setOcean,
    setFog,
    freezeTraffic,
    teleport,
    setPlayerScale,
    setHour,

    // Bulk iterators
    eachBuilding,
    eachVehicle,
    eachPedestrian,
    eachDino,

    // Animation & behavior
    animate,
    cancel,
    cancelAll,
    activeAnimators,
    spin,
    bob,
    wander,
    orbit,
    follow,
    chase,
    lookAt,
    float,
    gravity,
    _tickAnimators,

    // Object discovery & tagging
    tag,
    untag,
    findByTag,
    allTagged,
    clearTag,
    tags,
    lastSpawned,
    recentlyAdded,
    findByName,
    eachInScene,

    // Convenience constants & micro-utilities
    WORLD_HALF: (CITY && typeof CITY.worldHalf === "number" && CITY.worldHalf) || 260,
    PI: PI_C,
    TAU: TAU_C,
    random,
    randInt,
    pick: pickFrom,
    clamp: clampN,
    lerp: lerpN,
    degrees,
    radians,
    vec3,
    vec2,
    randomColor,

    // AI NPC brains
    makeIntelligent,
    unmakeIntelligent,

    // Escape hatches — for the rare "I need the raw thing" moment.
    THREE,
    scene: game.scene,
    game,
  };
}
