// =============================================================================
// VICE — BrainSystem: persistent-session Cursor Agent CLI brains for NPCs.
//
// Each intelligent NPC (lion, alien, ghost, pedestrian, ...) gets its OWN
// persistent Cursor Agent CLI session (kept alive across ticks via
// `agent --resume <sessionId>`) so its personality, memory, and back-story
// accumulate organically. The bridge endpoint `/brain` takes ONE NPC per
// call and returns ONE intent + the (possibly newly-minted) session id.
//
// To keep the developer laptop happy the registry is HARD-CAPPED (default 4)
// with strict FIFO eviction: a new addBrain() ALWAYS succeeds, and if we're
// at cap the oldest brain is evicted (and optionally removed from the scene)
// to make room. Insertion-order Map iteration is the FIFO source of truth.
//
// Between brain ticks, the chosen intent is executed procedurally in an
// allocation-free per-frame loop (mutating obj.position and obj.rotation.y).
// =============================================================================

import * as THREE from "three";

// ---------- Configuration ----------------------------------------------------

const DEFAULT_TICK_INTERVAL = 22;     // seconds between brain decisions per NPC
const DEFAULT_MAX_BRAINS = 4;         // hard FIFO cap on intelligent NPCs
const DEFAULT_BUBBLE_TTL = 5;         // seconds a speech bubble stays up
const DEFAULT_PER_CALL_TIMEOUT = 60000; // ms timeout per /brain request
const DEFAULT_SPEED = 1.4;            // m/s walk speed if info.speed omitted

const MAX_BUBBLE_POOL = 20;           // max <div class="npc-bubble"> in flight
const MAX_MEMORY = 6;                 // memory entries retained per brain

const WORLD_HALF = 260;               // ±world clamp (mirrors CITY.worldHalf)
const TAU = Math.PI * 2;

const TURN_LAMBDA = 6;                // exponential heading smoothing
const OBSERVE_LAMBDA = 6;             // same, for observe / stationary face

const WALK_STOP_DIST = 1;             // walk_to switches to idle within this
const FOLLOW_STOP_DIST = 3;           // follow_player stops within this
const FLEE_SPEED_MUL = 1.4;
const CHASE_SPEED_MUL = 1.6;

const WANDER_RADIUS = 25;             // m from homePos
const WANDER_INTERVAL = 4;            // average seconds between picks

const DANCE_SPIN_RAD_S = 2.2;
const DANCE_BOB_AMP = 0.15;
const DANCE_BOB_FREQ_RAD_S = 4;

const SIT_Y_DROP = 0.2;
const SIT_BREATH_AMP = 0.02;

const JUMP_DURATION = 0.8;            // seconds
const JUMP_PEAK = 1.8;                // metres

const NEARBY_RADIUS = 30;             // m for "nearby" entries
const NEARBY_MAX = 3;                 // up to N nearest brains reported

const FAILURE_BACKOFF_STEP = 10;      // seconds added per failed /brain call
const FAILURE_BACKOFF_MAX = 60;       // cap on accumulated backoff

const VALID_INTENTS = new Set([
  "idle",
  "wander",
  "walk_to",
  "follow_player",
  "flee_player",
  "dance",
  "observe",
  "chase_target",
  "sit",
  "jump",
]);

const VALID_MOODS = new Set([
  "happy",
  "angry",
  "curious",
  "afraid",
  "bored",
  "excited",
  "mischievous",
]);

const MOOD_BORDER_COLOR = {
  happy: "#54e6a4",
  angry: "#ff5a8c",
  curious: "#20e9ff",
  afraid: "#b24bff",
  bored: "#cccccc",
  excited: "#ffd34a",
  mischievous: "#ff8a3d",
};
const DEFAULT_BORDER_COLOR = "rgba(255,62,165,0.6)";

// Curated 80s-flavoured first names. _pickRandomName() chooses from here.
const NAMES_80S = [
  "Lupita", "Diego", "Tina", "Vinnie", "Marcy", "Hugo", "Cleo", "Sloane",
  "Reggie", "Marta", "Otis", "Pearl", "Quinn", "Rocco", "Sasha", "Bruno",
  "Stevie", "Tony", "Veronica", "Wolfe", "Yara", "Zeke", "Frankie", "Coco",
  "Mona", "Marlon", "Eddie", "Lola", "Gigi", "Theo", "Jules", "Trixie",
  "Vito", "Lana", "Iris", "Marco", "Esme", "Rio", "Sal", "Mickey",
  "Sky", "Tabby", "Uma", "Wendy", "Xander", "Yuki", "Zelda", "Apollo",
  "Aria", "Blaze", "Casey", "Dee", "Echo", "Gina", "Halo", "Iggy",
  "Jett", "Kiki", "Lex", "Nikki", "Ozzy", "Petra", "Quill", "Ramona",
  "Sage", "Tex", "Uri", "Vera", "Xena", "Zola", "Bambi", "Chester",
  "Dexter", "Elvira", "Faye", "Gizmo", "Honey", "Indie", "Jax", "Kira",
];

// Inline-style CSS shared by every bubble. Static rules only — border colour
// and screen position are written per-bubble.
const BUBBLE_STATIC_CSS = [
  "position:absolute",
  "transform:translate(-50%,-100%)",
  "padding:4px 10px",
  "border-radius:12px",
  "background:rgba(20,6,40,0.78)",
  "color:#fff",
  "font-family:'Orbitron',sans-serif",
  "font-size:11px",
  "letter-spacing:1px",
  "white-space:nowrap",
  "pointer-events:none",
  "box-shadow:0 0 10px rgba(255,62,165,0.4)",
  "z-index:30",
].join(";");

// =============================================================================
// BrainSystem
// =============================================================================

export class BrainSystem {
  /**
   * @param {object} opts
   *   @param {THREE.Scene} opts.scene
   *   @param {THREE.PerspectiveCamera} opts.camera
   *   @param {THREE.Vector3} opts.player   reference to game.player.position
   *   @param {string} opts.bridgeUrl       e.g. "http://localhost:5174"
   *   @param {HTMLElement} opts.hud        parent for DOM bubbles (document.body)
   *   @param {object} [opts.budget]
   *     tickInterval, maxBrains (default 4), maxConcurrent (default = maxBrains),
   *     bubbleTTL, perCallTimeout (ms).
   *   @param {Function} [opts.getWorld]    () => {timeOfDay, weather, playerMode}
   */
  constructor(opts = {}) {
    this.scene = opts.scene || null;
    this.camera = opts.camera || null;
    this.player = opts.player || null;
    this.bridgeUrl = (opts.bridgeUrl || "").replace(/\/+$/, "");
    this.hud =
      opts.hud || (typeof document !== "undefined" ? document.body : null);

    const budget = opts.budget || {};
    this.tickInterval = Number.isFinite(budget.tickInterval)
      ? Number(budget.tickInterval)
      : DEFAULT_TICK_INTERVAL;
    this.maxBrains = Number.isFinite(budget.maxBrains)
      ? Math.max(1, Math.floor(budget.maxBrains))
      : DEFAULT_MAX_BRAINS;
    this.maxConcurrent = Number.isFinite(budget.maxConcurrent)
      ? Math.max(1, Math.floor(budget.maxConcurrent))
      : this.maxBrains;
    this.bubbleTTL = Number.isFinite(budget.bubbleTTL)
      ? Number(budget.bubbleTTL)
      : DEFAULT_BUBBLE_TTL;
    this.perCallTimeout = Number.isFinite(budget.perCallTimeout)
      ? Number(budget.perCallTimeout)
      : DEFAULT_PER_CALL_TIMEOUT;

    // Optional dynamic world snapshot getter. Default is a static 19:30 dusk.
    this.getWorld =
      typeof opts.getWorld === "function"
        ? opts.getWorld
        : () => ({ timeOfDay: 19.5, weather: "clear", playerMode: "foot" });

    // Insertion-order Map → keys().next().value is the OLDEST brain (FIFO).
    this._brains = new Map();
    this._nextIdSeq = 1;
    this._elapsed = 0;       // accumulated dt seconds (drives wander / sway)
    this._inFlight = 0;      // currently-in-flight /brain requests
    this._disposed = false;

    // Pre-allocated scratch — never `new` in the hot loop.
    this._scratchV = new THREE.Vector3();
    this._scratchV2 = new THREE.Vector3();
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Register an Object3D as an intelligent NPC. ALWAYS succeeds — if the
   * registry is at cap, the OLDEST brain is evicted FIFO-style to make room.
   *
   * @param {THREE.Object3D} obj
   * @param {object} info  {name, personality, kind, intent, speed, owned?}
   *   - owned (default false): if true, eviction also removes obj from the
   *     scene; otherwise eviction just frees the brain (obj keeps its scene
   *     membership so it can revert to whatever procedural behavior it had).
   * @returns {string} the brain id (also stored on obj.userData.brainId).
   */
  addBrain(obj, info = {}) {
    if (this._disposed) return null; // cannot add after dispose
    if (!obj) return null;

    // If this exact obj already has a brain in the registry, reuse it.
    const existingId = obj.userData && obj.userData.brainId;
    if (existingId && this._brains.has(existingId)) {
      return existingId;
    }

    // Build the new brain entry up-front so we know its name for the
    // eviction log message.
    const id = `brain-${this._nextIdSeq++}`;
    const name = (typeof info.name === "string" && info.name.trim())
      ? info.name.trim()
      : this._pickRandomName();
    const personality = (typeof info.personality === "string" && info.personality.trim())
      ? info.personality.trim()
      : "ordinary citizen";
    const kind = (typeof info.kind === "string" && info.kind.trim())
      ? info.kind.trim()
      : "pedestrian";
    const speed = Number.isFinite(info.speed) ? Number(info.speed) : DEFAULT_SPEED;
    const initialIntent =
      typeof info.intent === "string" && VALID_INTENTS.has(info.intent)
        ? info.intent
        : "idle";
    const owned = info.owned === true;

    // FIFO evict the oldest entry while at cap (loop guards against the
    // cap being lowered between calls).
    while (this._brains.size >= this.maxBrains) {
      const oldestId = this._brains.keys().next().value;
      if (oldestId === undefined) break;
      this._evict(oldestId, name);
    }

    const now = this._now();
    const homeX = obj.position ? obj.position.x : 0;
    const homeY = obj.position ? obj.position.y : 0;
    const homeZ = obj.position ? obj.position.z : 0;

    const brain = {
      id,
      obj,
      name,
      personality,
      kind,
      speed,
      owned,
      intent: initialIntent,
      target: null,
      mood: "happy",
      say: "",
      saidAt: 0,
      bubbleEl: null,
      memory: [],
      // Jitter so brains added in the same frame don't tick simultaneously.
      lastDecisionAt: now - Math.random() * this.tickInterval,
      isThinking: false,
      hop: { active: false, t: 0 },
      wanderTarget: null,
      wanderNextPickAt: 0,
      homePos: { x: homeX, z: homeZ },
      homeY,
      sessionId: null,
      failureBackoff: 0,
      // In-flight AbortController for the brain's current /brain fetch
      // (null when idle). Stored so evict() can cancel cleanly.
      _abort: null,
    };

    if (!obj.userData) obj.userData = {};
    // Per updated spec we expose the brain handle as `brainOverride`.
    obj.userData.brainOverride = brain;
    obj.userData.brainId = id;

    this._brains.set(id, brain);
    return id;
  }

  /**
   * Remove and detach a brain. Does NOT remove obj from the scene even if
   * owned===true (caller is expected to manage that themselves).
   * @param {string|THREE.Object3D} idOrObj
   * @returns {boolean} true if a brain was removed.
   */
  removeBrain(idOrObj) {
    const brain = this._resolve(idOrObj);
    if (!brain) return false;
    this._teardown(brain, /*removeFromScene=*/ false);
    this._brains.delete(brain.id);
    return true;
  }

  /** Current number of intelligent NPCs registered. */
  count() {
    return this._brains.size;
  }

  /** maxBrains - count(); can be 0. */
  capacityRemaining() {
    return Math.max(0, this.maxBrains - this._brains.size);
  }

  /** True when count() === maxBrains. */
  isFull() {
    return this._brains.size >= this.maxBrains;
  }

  /**
   * Per-frame tick. Executes each brain's current intent procedurally,
   * schedules /brain calls when due, prunes orphans, and projects DOM
   * speech bubbles to screen.
   * @param {number} dt
   */
  update(dt) {
    if (this._disposed) return;
    if (!Number.isFinite(dt) || dt <= 0) return;

    this._elapsed += dt;
    const now = this._now();

    // Snapshot ids so an in-loop teardown can't disturb iteration.
    const ids = [];
    for (const id of this._brains.keys()) ids.push(id);

    for (let i = 0; i < ids.length; i++) {
      const brain = this._brains.get(ids[i]);
      if (!brain) continue;

      // Defensive: NPC was removed from the scene → drop its brain.
      if (!brain.obj || !brain.obj.parent) {
        this._teardown(brain, /*removeFromScene=*/ false);
        this._brains.delete(brain.id);
        continue;
      }

      // Procedural intent execution — wrapped so a single bad NPC can't
      // crash the loop for the others.
      try {
        this._executeIntent(brain, dt);
      } catch (err) {
        console.warn(
          `[brains] intent executor for '${brain.name}' threw, skipping frame:`,
          err
        );
      }

      // Possibly schedule a /brain call for this NPC.
      this._maybeSchedule(brain, now);
    }

    this._updateBubbles(now);
  }

  /** Tear down all brains, remove bubble DOM nodes, abort pending requests. */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    for (const brain of this._brains.values()) {
      this._teardown(brain, /*removeFromScene=*/ false);
    }
    this._brains.clear();
    this._inFlight = 0;
  }

  // ---------------------------------------------------------------------------
  // Eviction & teardown
  // ---------------------------------------------------------------------------

  /**
   * FIFO evict the brain identified by `id`, logging the displacement.
   * If the brain was created with `owned: true`, also removes its obj
   * from the scene (without disposing geometries/materials — they may
   * be shared with sibling NPCs).
   */
  _evict(id, newName) {
    const brain = this._brains.get(id);
    if (!brain) return;
    const ownedFlag = brain.owned ? "true" : "false";
    console.warn(
      `[brains] evicted '${brain.name}' (kind=${brain.kind}, owned=${ownedFlag}) to make room for new brain '${newName}'`
    );
    this._teardown(brain, /*removeFromScene=*/ brain.owned);
    this._brains.delete(id);
  }

  /**
   * Shared teardown: cancel any in-flight fetch, remove the speech bubble,
   * clear the brain pointer on userData, and (optionally) remove obj from
   * the scene. Never throws.
   */
  _teardown(brain, removeFromScene) {
    if (!brain) return;

    // 1) Cancel any in-flight /brain fetch for this brain.
    if (brain._abort) {
      try { brain._abort.abort(); } catch (_) { /* ignore */ }
      brain._abort = null;
      this._inFlight = Math.max(0, this._inFlight - 1);
    }

    // 2) Remove the speech bubble DOM node.
    if (brain.bubbleEl) {
      const el = brain.bubbleEl;
      brain.bubbleEl = null;
      try {
        if (el.parentNode) el.parentNode.removeChild(el);
      } catch (_) { /* ignore */ }
    }

    // 3) Clear userData pointers on the obj.
    const obj = brain.obj;
    if (obj && obj.userData) {
      if (obj.userData.brainOverride === brain) obj.userData.brainOverride = null;
      if (obj.userData.brainId === brain.id) obj.userData.brainId = null;
    }

    // 4) Optionally remove obj from the scene (eviction of owned NPC only).
    if (removeFromScene && obj && obj.parent) {
      try { obj.parent.remove(obj); } catch (_) { /* ignore */ }
    }
  }

  _resolve(idOrObj) {
    if (idOrObj == null) return null;
    if (typeof idOrObj === "string") {
      return this._brains.get(idOrObj) || null;
    }
    const id = idOrObj.userData && idOrObj.userData.brainId;
    if (id && this._brains.has(id)) return this._brains.get(id);
    if (idOrObj.userData && idOrObj.userData.brainOverride) {
      const b = idOrObj.userData.brainOverride;
      if (b && this._brains.has(b.id)) return b;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  _now() {
    return typeof performance !== "undefined"
      ? performance.now() * 0.001
      : Date.now() * 0.001;
  }

  /** Returns one of a curated list of 80s names. */
  _pickRandomName() {
    return NAMES_80S[Math.floor(Math.random() * NAMES_80S.length)];
  }

  /** Shortest-arc exponential angle smoother (mirrors utils.dampAngle). */
  _dampAngle(current, target, lambda, dt) {
    let diff = target - current;
    while (diff > Math.PI) diff -= TAU;
    while (diff < -Math.PI) diff += TAU;
    return current + diff * (1 - Math.exp(-lambda * dt));
  }

  _clampToWorld(v) {
    if (v < -WORLD_HALF) return -WORLD_HALF;
    if (v > WORLD_HALF) return WORLD_HALF;
    return v;
  }

  /**
   * Translate obj.position toward (tx, tz) at `brain.speed * speedMul` for
   * one frame; smoothly turn obj.rotation.y so local -Z faces the direction
   * of travel (matching agent_helpers convention so creatures spawned via
   * run_code don't moonwalk). Returns the pre-step distance (so callers
   * can detect arrival).
   */
  _walkToward(brain, tx, tz, dt, speedMul = 1) {
    const obj = brain.obj;
    const dx = tx - obj.position.x;
    const dz = tz - obj.position.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < 1e-8) return 0;
    const dist = Math.sqrt(d2);
    const inv = 1 / dist;
    const nx = dx * inv;
    const nz = dz * inv;
    // Local -Z forward (Three.js model convention used by helpers.*).
    const wantYaw = Math.atan2(-nx, -nz);
    obj.rotation.y = this._dampAngle(obj.rotation.y, wantYaw, TURN_LAMBDA, dt);
    const step = brain.speed * speedMul * dt;
    obj.position.x = this._clampToWorld(obj.position.x + nx * step);
    obj.position.z = this._clampToWorld(obj.position.z + nz * step);
    return dist;
  }

  // ---------------------------------------------------------------------------
  // Intent execution (allocation-free hot path)
  // ---------------------------------------------------------------------------

  _executeIntent(brain, dt) {
    const obj = brain.obj;
    const intent = brain.intent;
    const elapsed = this._elapsed;

    switch (intent) {
      case "idle": {
        // Gentle Y sway (per spec).
        obj.rotation.y += Math.sin(elapsed) * 0.01;
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
      case "wander": {
        if (!brain.wanderTarget || elapsed >= brain.wanderNextPickAt) {
          this._pickWanderTarget(brain);
        }
        const wt = brain.wanderTarget;
        if (wt) {
          const dist = this._walkToward(brain, wt.x, wt.z, dt, 1);
          if (dist < 1) this._pickWanderTarget(brain);
        }
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
      case "walk_to": {
        if (brain.target) {
          const dist = this._walkToward(
            brain,
            brain.target.x,
            brain.target.z,
            dt,
            1
          );
          if (dist <= WALK_STOP_DIST) {
            brain.intent = "idle";
            brain.target = null;
          }
        } else {
          brain.intent = "idle";
        }
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
      case "follow_player": {
        const p = this.player;
        if (p) {
          const dx = p.x - obj.position.x;
          const dz = p.z - obj.position.z;
          const distSq = dx * dx + dz * dz;
          if (distSq > FOLLOW_STOP_DIST * FOLLOW_STOP_DIST) {
            this._walkToward(brain, p.x, p.z, dt, 1);
          } else if (distSq > 1e-6) {
            // Stopped — keep facing the player so we don't look frozen.
            const wantYaw = Math.atan2(-dx, -dz);
            obj.rotation.y = this._dampAngle(
              obj.rotation.y,
              wantYaw,
              OBSERVE_LAMBDA,
              dt
            );
          }
        }
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
      case "flee_player": {
        const p = this.player;
        if (p) {
          const dx = obj.position.x - p.x;
          const dz = obj.position.z - p.z;
          const dist = Math.sqrt(dx * dx + dz * dz) || 1e-3;
          const inv = 1 / dist;
          // Aim 10m further along the away vector each tick — far enough
          // that the brain doesn't lose interest mid-flee.
          const tx = obj.position.x + dx * inv * 10;
          const tz = obj.position.z + dz * inv * 10;
          this._walkToward(brain, tx, tz, dt, FLEE_SPEED_MUL);
        }
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
      case "dance": {
        obj.rotation.y += DANCE_SPIN_RAD_S * dt;
        obj.position.y =
          brain.homeY + Math.sin(elapsed * DANCE_BOB_FREQ_RAD_S) * DANCE_BOB_AMP;
        break;
      }
      case "observe": {
        const p = this.player;
        if (p) {
          const dx = p.x - obj.position.x;
          const dz = p.z - obj.position.z;
          if (dx * dx + dz * dz > 1e-6) {
            const wantYaw = Math.atan2(-dx, -dz);
            obj.rotation.y = this._dampAngle(
              obj.rotation.y,
              wantYaw,
              OBSERVE_LAMBDA,
              dt
            );
          }
        }
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
      case "chase_target": {
        if (brain.target) {
          this._walkToward(
            brain,
            brain.target.x,
            brain.target.z,
            dt,
            CHASE_SPEED_MUL
          );
        }
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
      case "sit": {
        obj.position.y =
          Math.max(0, brain.homeY - SIT_Y_DROP) +
          Math.sin(elapsed * 2) * SIT_BREATH_AMP;
        break;
      }
      case "jump": {
        if (!brain.hop.active) {
          brain.hop.active = true;
          brain.hop.t = 0;
        }
        brain.hop.t += dt;
        const t = brain.hop.t / JUMP_DURATION;
        if (t >= 1) {
          brain.hop.active = false;
          brain.hop.t = 0;
          obj.position.y = brain.homeY;
          brain.intent = "idle";
        } else {
          // Parabolic arc: 4t(1-t) peaks at 1 when t=0.5.
          const arc = 4 * t * (1 - t) * JUMP_PEAK;
          obj.position.y = brain.homeY + arc;
        }
        break;
      }
      default: {
        // Unknown intent → behave like idle.
        if (obj.position.y !== brain.homeY) obj.position.y = brain.homeY;
        break;
      }
    }
  }

  /** Pick a new wander target inside `WANDER_RADIUS` m of homePos. */
  _pickWanderTarget(brain) {
    const angle = Math.random() * TAU;
    // sqrt → uniform distribution over the disc area.
    const r = Math.sqrt(Math.random()) * WANDER_RADIUS;
    const tx = this._clampToWorld(brain.homePos.x + Math.cos(angle) * r);
    const tz = this._clampToWorld(brain.homePos.z + Math.sin(angle) * r);
    if (!brain.wanderTarget) {
      brain.wanderTarget = { x: tx, z: tz };
    } else {
      brain.wanderTarget.x = tx;
      brain.wanderTarget.z = tz;
    }
    brain.wanderNextPickAt =
      this._elapsed + WANDER_INTERVAL * (0.8 + Math.random() * 0.4);
  }

  // ---------------------------------------------------------------------------
  // /brain scheduling — per-NPC, with per-brain AbortController.
  // ---------------------------------------------------------------------------

  _maybeSchedule(brain, now) {
    if (brain.isThinking) return;
    if (this._inFlight >= this.maxConcurrent) return;
    if (!this.bridgeUrl) return;
    const wait = now - brain.lastDecisionAt - brain.failureBackoff;
    if (wait < this.tickInterval) return;
    // Fire-and-forget; _postBrain manages all state transitions internally.
    this._postBrain(brain).catch((err) => {
      console.warn("[brains] unexpected error scheduling brain post:", err);
    });
  }

  async _postBrain(brain) {
    brain.isThinking = true;
    this._inFlight++;

    let controller = null;
    let timeoutId = null;
    if (typeof AbortController !== "undefined") {
      controller = new AbortController();
      brain._abort = controller;
      timeoutId = setTimeout(() => {
        try { controller.abort(); } catch (_) { /* ignore */ }
      }, this.perCallTimeout);
    }

    try {
      const body = {
        npc: this._packNpc(brain),
        world: this._packWorld(),
      };
      if (brain.sessionId) body.sessionId = brain.sessionId;

      const res = await fetch(this.bridgeUrl + "/brain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) {
        throw new Error(`bridge /brain returned ${res.status}`);
      }
      const data = await res.json();
      this._applyResponse(brain, data);
      brain.failureBackoff = 0;
    } catch (err) {
      brain.failureBackoff = Math.min(
        FAILURE_BACKOFF_MAX,
        brain.failureBackoff + FAILURE_BACKOFF_STEP
      );
      const msg = err && err.message ? err.message : String(err);
      console.warn(
        `[brains] /brain failed for '${brain.name}' (${brain.id}): ${msg}`
      );
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
      // If teardown ran during the fetch it already decremented _inFlight
      // and cleared brain._abort; guard against double-counting.
      if (brain._abort === controller && controller !== null) {
        brain._abort = null;
        this._inFlight = Math.max(0, this._inFlight - 1);
      } else if (controller === null) {
        // No AbortController path (very old environments).
        this._inFlight = Math.max(0, this._inFlight - 1);
      }
      brain.isThinking = false;
      brain.lastDecisionAt = this._now();
    }
  }

  /** Build the {npc} half of a /brain request body. Small alloc, off hot path. */
  _packNpc(brain) {
    const obj = brain.obj;
    const px = obj.position.x;
    const pz = obj.position.z;
    let distToPlayer = 0;
    if (this.player) {
      distToPlayer = Math.hypot(this.player.x - px, this.player.z - pz);
    }
    return {
      id: brain.id,
      name: brain.name,
      personality: brain.personality,
      kind: brain.kind,
      position: {
        x: Math.round(px * 10) / 10,
        z: Math.round(pz * 10) / 10,
      },
      intent: brain.intent,
      mood: brain.mood,
      distanceToPlayer: Math.round(distToPlayer * 10) / 10,
      nearby: this._packNearby(brain),
      memory: brain.memory.slice(),
    };
  }

  /** Up to NEARBY_MAX intelligent NPCs within NEARBY_RADIUS, nearest-first. */
  _packNearby(brain) {
    const out = [];
    const px = brain.obj.position.x;
    const pz = brain.obj.position.z;
    const r2 = NEARBY_RADIUS * NEARBY_RADIUS;
    const cand = [];
    for (const other of this._brains.values()) {
      if (other === brain) continue;
      if (!other.obj || !other.obj.parent) continue;
      const dx = other.obj.position.x - px;
      const dz = other.obj.position.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 <= r2) cand.push({ kind: other.kind, d: Math.sqrt(d2) });
    }
    cand.sort((a, b) => a.d - b.d);
    for (let i = 0; i < Math.min(NEARBY_MAX, cand.length); i++) {
      out.push({
        kind: cand[i].kind,
        distance: Math.round(cand[i].d * 10) / 10,
      });
    }
    return out;
  }

  /** Build the {world} half of a /brain request body. */
  _packWorld() {
    try {
      const w = this.getWorld() || {};
      return {
        timeOfDay: Number.isFinite(w.timeOfDay) ? Number(w.timeOfDay) : 19.5,
        weather: typeof w.weather === "string" ? w.weather : "clear",
        playerMode:
          typeof w.playerMode === "string" ? w.playerMode : "foot",
      };
    } catch (_) {
      return { timeOfDay: 19.5, weather: "clear", playerMode: "foot" };
    }
  }

  /**
   * Apply a `{intent, sessionId}` envelope from the bridge to `brain`.
   * Persists sessionId, validates the intent string, copies target / mood /
   * say fields, and appends a "decided to <intent>" memory entry.
   */
  _applyResponse(brain, data) {
    if (!data || typeof data !== "object") {
      throw new Error("malformed brain response (not an object)");
    }
    if (typeof data.sessionId === "string" && data.sessionId.length > 0) {
      brain.sessionId = data.sessionId;
    }
    const intentObj = data.intent;
    if (!intentObj || typeof intentObj !== "object") {
      throw new Error("missing intent in brain response");
    }

    const nextIntent =
      typeof intentObj.intent === "string" && VALID_INTENTS.has(intentObj.intent)
        ? intentObj.intent
        : "idle";
    const prevIntent = brain.intent;
    brain.intent = nextIntent;

    // target only meaningful for walk_to / chase_target.
    if (nextIntent === "walk_to" || nextIntent === "chase_target") {
      const t = intentObj.target;
      if (t && Number.isFinite(t.x) && Number.isFinite(t.z)) {
        brain.target = {
          x: this._clampToWorld(Number(t.x)),
          z: this._clampToWorld(Number(t.z)),
        };
      } else {
        // No target supplied → fall back to idle to avoid spinning forever.
        brain.intent = "idle";
        brain.target = null;
      }
    } else {
      brain.target = null;
    }

    // Reset stateful executors when entering them fresh.
    if (nextIntent === "wander" && prevIntent !== "wander") {
      brain.wanderTarget = null;
      brain.wanderNextPickAt = 0;
    }
    if (nextIntent === "jump") {
      // Always restart the hop on jump (even jump→jump).
      brain.hop.active = false;
      brain.hop.t = 0;
    }

    if (typeof intentObj.mood === "string" && VALID_MOODS.has(intentObj.mood)) {
      brain.mood = intentObj.mood;
    }

    const sayRaw =
      typeof intentObj.say === "string" ? intentObj.say.trim() : "";
    if (sayRaw) {
      brain.say = sayRaw.slice(0, 60);
      brain.saidAt = this._now();
      this._setBubble(brain);
    }

    this._appendMemory(brain, `decided to ${brain.intent}`);
  }

  _appendMemory(brain, entry) {
    brain.memory.push(entry);
    while (brain.memory.length > MAX_MEMORY) brain.memory.shift();
  }

  // ---------------------------------------------------------------------------
  // Speech bubble overlay (DOM pool, allocation-free per-frame projection)
  // ---------------------------------------------------------------------------

  /**
   * Create or update the bubble DOM element for `brain`. If the pool is
   * full, the OLDEST other bubble (smallest saidAt) is recycled. Called
   * from _applyResponse — off the hot loop.
   */
  _setBubble(brain) {
    if (!this.hud) return;

    if (!brain.bubbleEl) {
      // Count live bubbles (excluding the slot we're about to fill).
      let liveCount = 0;
      let oldestOther = null;
      let oldestAt = Infinity;
      for (const b of this._brains.values()) {
        if (b.bubbleEl) {
          liveCount++;
          if (b !== brain && b.saidAt < oldestAt) {
            oldestAt = b.saidAt;
            oldestOther = b;
          }
        }
      }
      let el;
      if (liveCount >= MAX_BUBBLE_POOL && oldestOther) {
        // Recycle the oldest in-use element.
        el = oldestOther.bubbleEl;
        oldestOther.bubbleEl = null;
      } else {
        try {
          el = document.createElement("div");
          el.className = "npc-bubble";
          this.hud.appendChild(el);
        } catch (_) {
          return;
        }
      }
      brain.bubbleEl = el;
    }

    const el = brain.bubbleEl;
    el.textContent = brain.say;
    const borderColor = MOOD_BORDER_COLOR[brain.mood] || DEFAULT_BORDER_COLOR;
    el.style.cssText = `${BUBBLE_STATIC_CSS};border:1px solid ${borderColor};`;
    // Hide until _updateBubbles places it on the next frame (avoids a
    // single-frame mis-positioned flash when recycled).
    el.style.display = "none";
  }

  /**
   * Per-frame: project each active bubble's head position to screen space,
   * hide if behind the camera or off-screen, remove if TTL expired.
   * Allocation-free — uses pre-allocated scratch vectors only.
   */
  _updateBubbles(now) {
    if (!this.camera) return;
    const camera = this.camera;
    const ttl = this.bubbleTTL;
    const W =
      (typeof window !== "undefined" && Number.isFinite(window.innerWidth))
        ? window.innerWidth
        : 1024;
    const H =
      (typeof window !== "undefined" && Number.isFinite(window.innerHeight))
        ? window.innerHeight
        : 768;

    // Camera forward vector in world space (cheap; computed once per frame).
    this._scratchV2.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const fx = this._scratchV2.x;
    const fy = this._scratchV2.y;
    const fz = this._scratchV2.z;
    const cpx = camera.position.x;
    const cpy = camera.position.y;
    const cpz = camera.position.z;

    for (const brain of this._brains.values()) {
      const el = brain.bubbleEl;
      if (!el) continue;

      if (!brain.saidAt || now - brain.saidAt > ttl) {
        // TTL expired — remove from DOM, free slot in pool.
        brain.bubbleEl = null;
        try { if (el.parentNode) el.parentNode.removeChild(el); } catch (_) { /* ignore */ }
        continue;
      }

      const obj = brain.obj;
      if (!obj || !obj.parent) {
        // Orphaned obj — hide. The next update() pass will teardown.
        el.style.display = "none";
        continue;
      }

      // Reliable "behind camera" rejection via dot product (NDC z alone
      // wraps weirdly for points behind the near plane).
      const hx = obj.position.x;
      const hy = obj.position.y + 2.2;
      const hz = obj.position.z;
      const ddx = hx - cpx;
      const ddy = hy - cpy;
      const ddz = hz - cpz;
      if (ddx * fx + ddy * fy + ddz * fz <= 0) {
        el.style.display = "none";
        continue;
      }

      // Project to NDC then to viewport pixels.
      this._scratchV.set(hx, hy, hz);
      try {
        this._scratchV.project(camera);
      } catch (_) {
        el.style.display = "none";
        continue;
      }
      // Generous slack so partially-visible bubbles stay drawn near edges.
      if (
        this._scratchV.x < -1.2 ||
        this._scratchV.x > 1.2 ||
        this._scratchV.y < -1.2 ||
        this._scratchV.y > 1.2
      ) {
        el.style.display = "none";
        continue;
      }
      const sx = (this._scratchV.x * 0.5 + 0.5) * W;
      const sy = (-this._scratchV.y * 0.5 + 0.5) * H;
      el.style.left = `${sx.toFixed(1)}px`;
      el.style.top = `${sy.toFixed(1)}px`;
      if (el.style.display !== "block") el.style.display = "block";
    }
  }
}
