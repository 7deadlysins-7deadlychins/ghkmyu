/**
 * audio.js - Procedural WebAudio sound engine.
 *
 * Synthesizes every sound in-browser with no audio files: an RPM-driven engine
 * drone (oscillators through a lowpass filter), a looping 80s synthwave
 * bassline + lead, and one-shot blip and noise-based impact effects. All nodes
 * hang off a master gain that is created lazily on start().
 */
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.engine = null;
    this.musicGain = null;
    this.enabled = false;
  }

  start() {
    if (this.enabled) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.65;
      this.master.connect(this.ctx.destination);
      this.enabled = true;
      this._buildEngine();
      this._buildMusic();
    } catch (e) {
      console.warn("WebAudio not available:", e);
    }
  }

  _buildEngine() {
    const ctx = this.ctx;
    // Sawtooth + sub sine, lowpass filter, gain controlled by RPM
    const osc1 = ctx.createOscillator();
    osc1.type = "sawtooth";
    osc1.frequency.value = 60;
    const osc2 = ctx.createOscillator();
    osc2.type = "square";
    osc2.frequency.value = 80;
    const sub = ctx.createOscillator();
    sub.type = "sine";
    sub.frequency.value = 35;

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 700;
    filter.Q.value = 6;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    osc1.connect(filter);
    osc2.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);

    osc1.start();
    osc2.start();
    sub.start();

    this.engine = { osc1, osc2, sub, filter, gain };
  }

  // 0..1 throttle, 0..1 speedFrac
  setEngine(throttle, speedFrac) {
    if (!this.enabled || !this.engine) return;
    const t = this.ctx.currentTime;
    const target = 60 + speedFrac * 240 + throttle * 60;
    this.engine.osc1.frequency.cancelScheduledValues(t);
    this.engine.osc1.frequency.linearRampToValueAtTime(target, t + 0.05);
    this.engine.osc2.frequency.linearRampToValueAtTime(target * 1.5, t + 0.05);
    this.engine.sub.frequency.linearRampToValueAtTime(target * 0.5, t + 0.05);
    this.engine.filter.frequency.linearRampToValueAtTime(
      400 + speedFrac * 1600 + throttle * 600,
      t + 0.1
    );
    const targetGain = 0.06 + speedFrac * 0.22 + throttle * 0.06;
    this.engine.gain.gain.linearRampToValueAtTime(targetGain, t + 0.1);
  }

  silenceEngine() {
    if (!this.enabled || !this.engine) return;
    const t = this.ctx.currentTime;
    this.engine.gain.gain.cancelScheduledValues(t);
    this.engine.gain.gain.linearRampToValueAtTime(0, t + 0.2);
  }

  // Short impact sound (collision)
  impact(strength = 1) {
    if (!this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const noiseBuf = ctx.createBuffer(1, 4410, 44100);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    }
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 800 + Math.random() * 600;
    const g = ctx.createGain();
    g.gain.value = Math.min(0.7, 0.3 * strength);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + 0.3);
  }

  blip() {
    if (!this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "square";
    osc.frequency.value = 880;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0, t);
    g.gain.linearRampToValueAtTime(0.18, t + 0.02);
    g.gain.linearRampToValueAtTime(0.0, t + 0.18);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  // Simple looping retro synth-wave bassline (gives the Vice City vibe).
  _buildMusic() {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.value = 0.07;
    g.connect(this.master);
    this.musicGain = g;

    const bass = ctx.createOscillator();
    bass.type = "sawtooth";
    bass.frequency.value = 65.4; // C2
    const bassFilter = ctx.createBiquadFilter();
    bassFilter.type = "lowpass";
    bassFilter.frequency.value = 280;
    bassFilter.Q.value = 4;
    const bassGain = ctx.createGain();
    bassGain.gain.value = 0.6;
    bass.connect(bassFilter);
    bassFilter.connect(bassGain);
    bassGain.connect(g);
    bass.start();

    const lead = ctx.createOscillator();
    lead.type = "triangle";
    lead.frequency.value = 261.6; // C4
    const leadGain = ctx.createGain();
    leadGain.gain.value = 0.2;
    lead.connect(leadGain);
    leadGain.connect(g);
    lead.start();

    // Pattern of bass notes (C minor pentatonic vibes)
    const notes = [65.4, 65.4, 87.3, 98.0, 65.4, 65.4, 130.8, 98.0];
    const leadNotes = [523.25, 587.33, 622.25, 523.25, 466.16, 466.16, 523.25, 392];
    let i = 0;
    const bpm = 96;
    const stepMs = (60 / bpm) * 1000 / 2;
    setInterval(() => {
      if (!this.enabled) return;
      const tt = ctx.currentTime;
      bass.frequency.setValueAtTime(notes[i % notes.length], tt);
      lead.frequency.setValueAtTime(leadNotes[i % leadNotes.length], tt);
      // Pluck the lead
      leadGain.gain.cancelScheduledValues(tt);
      leadGain.gain.setValueAtTime(0.0, tt);
      leadGain.gain.linearRampToValueAtTime(0.22, tt + 0.01);
      leadGain.gain.linearRampToValueAtTime(0.0, tt + 0.18);
      i++;
    }, stepMs);
  }

  setMusicVolume(v) {
    if (!this.musicGain) return;
    this.musicGain.gain.value = v;
  }
}
