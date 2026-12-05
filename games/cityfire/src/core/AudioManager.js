// Fully procedural audio (WebAudio synthesis) - no external sound files, so the
// game never breaks because an asset is missing. Every call is guarded: if the
// AudioContext is unavailable the whole manager silently no-ops.
import * as THREE from 'three';

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.master = null;
    this.volume = 0.7;
    this.listenerPos = new THREE.Vector3();
    this.listenerFwd = new THREE.Vector3(0, 0, -1);
    this.listenerRight = new THREE.Vector3(1, 0, 0);
    this._noise = null;
    this._lastStep = 0;
    this._voices = 0;          // crude polyphony guard
  }

  init() {
    if (this.ready) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.ratio.value = 12;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
      this.ready = true;
    } catch (e) {
      console.warn('[audio] disabled:', e.message);
      this.ready = false;
    }
  }

  resume() { if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {}); }
  setVolume(v) { this.volume = v; if (this.master) this.master.gain.value = v; }

  updateListener(pos, forward) {
    this.listenerPos.copy(pos);
    this.listenerFwd.set(forward.x, 0, forward.z).normalize();
    this.listenerRight.set(-this.listenerFwd.z, 0, this.listenerFwd.x);
  }

  /** Distance gain + stereo pan for a world position. Returns null if inaudible. */
  _spatial(pos, range = 70) {
    if (!pos) return { gain: 1, pan: 0 };
    const dx = pos.x - this.listenerPos.x, dy = pos.y - this.listenerPos.y, dz = pos.z - this.listenerPos.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > range) return null;
    const gain = Math.pow(1 - d / range, 1.6);
    if (gain < 0.005) return null;
    const inv = d > 0.01 ? 1 / d : 0;
    const pan = Math.max(-0.9, Math.min(0.9, (dx * inv) * this.listenerRight.x + (dz * inv) * this.listenerRight.z));
    return { gain, pan, dist: d };
  }

  _out(gain, pan) {
    if (!this.ready) return null;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    if (this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p); p.connect(this.master);
    } else {
      g.connect(this.master);
    }
    return g;
  }

  get noiseBuffer() {
    if (!this._noise && this.ready) {
      const len = this.ctx.sampleRate * 1.2;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this._noise = buf;
    }
    return this._noise;
  }

  _noiseSource(playbackRate = 1) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuffer;
    s.loop = true;
    s.playbackRate.value = playbackRate;
    return s;
  }

  // ---------------------------------------------------------------- weapons
  /** kind: 'pistol' | 'rifle' | 'shotgun' | 'smg' | 'sniper' */
  gunshot(kind = 'pistol', pos = null, isPlayer = false) {
    if (!this.ready) return;
    const sp = isPlayer ? { gain: 1, pan: 0 } : this._spatial(pos, 190);
    if (!sp) return;
    const t = this.ctx.currentTime;
    const cfg = {
      pistol:  { vol: 0.42, dur: 0.20, lp: 3400, body: 150, punch: 0.9 },
      smg:     { vol: 0.34, dur: 0.15, lp: 4200, body: 190, punch: 0.75 },
      rifle:   { vol: 0.55, dur: 0.28, lp: 5200, body: 110, punch: 1.25 },
      shotgun: { vol: 0.70, dur: 0.42, lp: 2100, body:  74, punch: 1.6 },
      sniper:  { vol: 0.80, dur: 0.55, lp: 2600, body:  62, punch: 1.9 },
    }[kind] || { vol: 0.4, dur: 0.2, lp: 3400, body: 150, punch: 1 };

    const vol = cfg.vol * sp.gain * (isPlayer ? 0.85 : 1);
    const out = this._out(vol, sp.pan || 0);
    if (!out) return;

    // Crack: filtered noise burst.
    const n = this._noiseSource(1.4);
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'lowpass'; bp.frequency.value = cfg.lp; bp.Q.value = 0.9;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(1, t);
    ng.gain.exponentialRampToValueAtTime(0.0008, t + cfg.dur);
    n.connect(bp); bp.connect(ng); ng.connect(out);
    n.start(t); n.stop(t + cfg.dur + 0.02);

    // Body: descending sine thump gives the shot weight.
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(cfg.body * 2.6, t);
    o.frequency.exponentialRampToValueAtTime(cfg.body * 0.5, t + cfg.dur * 0.8);
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(0.85 * cfg.punch, t);
    og.gain.exponentialRampToValueAtTime(0.0008, t + cfg.dur * 0.9);
    o.connect(og); og.connect(out);
    o.start(t); o.stop(t + cfg.dur + 0.02);

    // Distant shots get a tail so the city feels big.
    if (!isPlayer && sp.dist > 25) {
      const tail = this._noiseSource(0.5);
      const tf = this.ctx.createBiquadFilter();
      tf.type = 'lowpass'; tf.frequency.value = 700;
      const tg = this.ctx.createGain();
      tg.gain.setValueAtTime(0.0001, t);
      tg.gain.exponentialRampToValueAtTime(0.35, t + 0.03);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      tail.connect(tf); tf.connect(tg); tg.connect(out);
      tail.start(t); tail.stop(t + 0.65);
    }
  }

  dryFire() { this._click(900, 0.05, 0.10); }

  reloadStep(step = 0) {
    if (!this.ready) return;
    const freqs = [420, 260, 620];
    this._click(freqs[step % 3], 0.07, 0.14, 0.85);
  }

  _click(freq, dur, vol, rate = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const out = this._out(vol, 0);
    if (!out) return;
    const n = this._noiseSource(rate);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f); f.connect(g); g.connect(out);
    n.start(t); n.stop(t + dur + 0.01);
  }

  // ---------------------------------------------------------------- feedback
  hitmarker(headshot = false) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.20, 0);
    if (!out) return;
    const o = this.ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(headshot ? 1500 : 1050, t);
    o.frequency.exponentialRampToValueAtTime(headshot ? 2100 : 780, t + 0.07);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(g); g.connect(out);
    o.start(t); o.stop(t + 0.1);
  }

  impact(pos, surface = 'concrete') {
    if (!this.ready) return;
    const sp = this._spatial(pos, 60);
    if (!sp) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.3 * sp.gain, sp.pan);
    if (!out) return;
    const rates = { concrete: 1.6, metal: 2.6, glass: 3.2, flesh: 0.6, dirt: 0.8 };
    const n = this._noiseSource(rates[surface] ?? 1.6);
    const f = this.ctx.createBiquadFilter();
    f.type = surface === 'flesh' ? 'lowpass' : 'highpass';
    f.frequency.value = surface === 'flesh' ? 600 : 1400;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (surface === 'metal' ? 0.16 : 0.07));
    n.connect(f); f.connect(g); g.connect(out);
    n.start(t); n.stop(t + 0.2);

    if (surface === 'metal') {
      const o = this.ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(2400 + Math.random() * 900, t);
      o.frequency.exponentialRampToValueAtTime(900, t + 0.14);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.22, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      o.connect(og); og.connect(out);
      o.start(t); o.stop(t + 0.16);
    }
  }

  footstep(pos, running = false, isPlayer = false) {
    if (!this.ready) return;
    const now = this.ctx.currentTime;
    if (isPlayer && now - this._lastStep < 0.12) return;
    if (isPlayer) this._lastStep = now;
    const sp = isPlayer ? { gain: 0.5, pan: 0 } : this._spatial(pos, 26);
    if (!sp) return;
    const out = this._out((running ? 0.16 : 0.10) * sp.gain, sp.pan || 0);
    if (!out) return;
    const n = this._noiseSource(0.55 + Math.random() * 0.3);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 900 + Math.random() * 400;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(1, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    n.connect(f); f.connect(g); g.connect(out);
    n.start(now); n.stop(now + 0.1);
  }

  explosion(pos) {
    if (!this.ready) return;
    const sp = this._spatial(pos, 260);
    if (!sp) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.95 * sp.gain, sp.pan);
    if (!out) return;
    const n = this._noiseSource(0.42);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(2400, t);
    f.frequency.exponentialRampToValueAtTime(160, t + 1.1);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.3);
    n.connect(f); f.connect(g); g.connect(out);
    n.start(t); n.stop(t + 1.35);

    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 0.7);
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(1.1, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.85);
    o.connect(og); og.connect(out);
    o.start(t); o.stop(t + 0.9);
  }

  crash(pos, strength = 1) {
    if (!this.ready) return;
    const sp = this._spatial(pos, 120);
    if (!sp) return;
    const t = this.ctx.currentTime;
    const out = this._out(Math.min(0.8, 0.35 * strength) * sp.gain, sp.pan);
    if (!out) return;
    const n = this._noiseSource(1.1);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 1500; f.Q.value = 0.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
    n.connect(f); f.connect(g); g.connect(out);
    n.start(t); n.stop(t + 0.35);
  }

  /** Short vocal-ish blip so NPC reactions read without voice assets. */
  bark(pos, kind = 'panic') {
    if (!this.ready) return;
    const sp = this._spatial(pos, 45);
    if (!sp || this._voices > 6) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.16 * sp.gain, sp.pan);
    if (!out) return;
    this._voices++;
    setTimeout(() => this._voices--, 400);
    const base = kind === 'panic' ? 380 : kind === 'alert' ? 240 : 300;
    const o = this.ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(base * (0.85 + Math.random() * 0.4), t);
    o.frequency.linearRampToValueAtTime(base * (kind === 'panic' ? 1.7 : 0.7), t + 0.22);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 2.5;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.6, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    o.connect(f); f.connect(g); g.connect(out);
    o.start(t); o.stop(t + 0.28);
  }

  ui(kind = 'click') {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.16, 0);
    if (!out) return;
    const o = this.ctx.createOscillator();
    o.type = 'square';
    const f = { click: 620, ok: 880, bad: 180, cash: 1200, level: 440 }[kind] ?? 620;
    o.frequency.setValueAtTime(f, t);
    if (kind === 'cash') o.frequency.exponentialRampToValueAtTime(f * 1.7, t + 0.1);
    if (kind === 'bad') o.frequency.exponentialRampToValueAtTime(90, t + 0.18);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (kind === 'bad' ? 0.2 : 0.12));
    o.connect(g); g.connect(out);
    o.start(t); o.stop(t + 0.22);
  }

  /** Rising sting used when the wanted level increases. */
  wantedSting(level) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.3, 0);
    if (!out) return;
    for (let i = 0; i < 3; i++) {
      const o = this.ctx.createOscillator();
      o.type = 'sawtooth';
      const base = 140 + level * 24;
      o.frequency.setValueAtTime(base * (1 + i * 0.5), t + i * 0.09);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + i * 0.09);
      g.gain.linearRampToValueAtTime(0.35, t + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.3);
      o.connect(g); g.connect(out);
      o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.32);
    }
  }

  // ---------------------------------------------------------------- loops
  /** Continuous engine tone. Returns a handle with update()/stop(). */
  createEngine() {
    if (!this.ready) return NULL_LOOP;
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (pan) { gain.connect(pan); pan.connect(this.master); } else gain.connect(this.master);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 60;
    const osc2 = ctx.createOscillator();
    osc2.type = 'square';
    osc2.frequency.value = 31;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 620; lp.Q.value = 3;
    const g2 = ctx.createGain(); g2.gain.value = 0.35;
    osc.connect(lp); osc2.connect(g2); g2.connect(lp); lp.connect(gain);
    try { osc.start(); osc2.start(); } catch { /* already started */ }

    return {
      alive: true,
      update(rpm01, volume, panVal = 0) {
        if (!this.alive) return;
        const f = 42 + rpm01 * 210;
        osc.frequency.setTargetAtTime(f, ctx.currentTime, 0.06);
        osc2.frequency.setTargetAtTime(f * 0.5, ctx.currentTime, 0.06);
        lp.frequency.setTargetAtTime(420 + rpm01 * 1700, ctx.currentTime, 0.08);
        gain.gain.setTargetAtTime(volume * 0.16, ctx.currentTime, 0.08);
        if (pan) pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, panVal)), ctx.currentTime, 0.1);
      },
      stop() {
        if (!this.alive) return;
        this.alive = false;
        gain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
        setTimeout(() => { try { osc.stop(); osc2.stop(); } catch {} }, 260);
      },
    };
  }

  /** Two-tone police siren. */
  createSiren() {
    if (!this.ready) return NULL_LOOP;
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (pan) { gain.connect(pan); pan.connect(this.master); } else gain.connect(this.master);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 700;
    const lfo = ctx.createOscillator();
    lfo.type = 'triangle';
    lfo.frequency.value = 0.9;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 320;
    lfo.connect(lfoGain); lfoGain.connect(osc.frequency);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 1100; bp.Q.value = 1.5;
    osc.connect(bp); bp.connect(gain);
    try { osc.start(); lfo.start(); } catch {}

    return {
      alive: true,
      update(volume, panVal = 0) {
        if (!this.alive) return;
        gain.gain.setTargetAtTime(volume * 0.09, ctx.currentTime, 0.15);
        if (pan) pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, panVal)), ctx.currentTime, 0.12);
      },
      stop() {
        if (!this.alive) return;
        this.alive = false;
        gain.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
        setTimeout(() => { try { osc.stop(); lfo.stop(); } catch {} }, 400);
      },
    };
  }

  horn(pos) {
    if (!this.ready) return;
    const sp = this._spatial(pos, 90);
    if (!sp) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.22 * sp.gain, sp.pan);
    if (!out) return;
    [420, 520].forEach((f) => {
      const o = this.ctx.createOscillator();
      o.type = 'sawtooth'; o.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.4, t + 0.02);
      g.gain.setValueAtTime(0.4, t + 0.3);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g); g.connect(out);
      o.start(t); o.stop(t + 0.46);
    });
  }

  skid(pos, intensity) {
    if (!this.ready || intensity < 0.15) return;
    const sp = this._spatial(pos, 60);
    if (!sp) return;
    const t = this.ctx.currentTime;
    const out = this._out(0.12 * intensity * sp.gain, sp.pan);
    if (!out) return;
    const n = this._noiseSource(0.8);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.6, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    n.connect(f); f.connect(g); g.connect(out);
    n.start(t); n.stop(t + 0.22);
  }
}

const NULL_LOOP = { alive: false, update() {}, stop() {} };
