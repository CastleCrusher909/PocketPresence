// All sound is synthesized with Web Audio: no asset files needed.
export class GameAudio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.excite = 0;
  }

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.enabled ? 0.8 : 0;
    this.master.connect(ctx.destination);
    // noise buffer
    const len = ctx.sampleRate * 3;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0526;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.18; // pink-ish
    }
    this.noise = buf;
    // crowd bed: two filtered noise layers
    this.crowdGain = ctx.createGain();
    this.crowdGain.gain.value = 0.16;
    this.crowdGain.connect(this.master);
    const mk = (freq, q, gain) => {
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      src.playbackRate.value = 0.8 + Math.random() * 0.4;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = gain;
      src.connect(f); f.connect(g); g.connect(this.crowdGain);
      src.start();
      return g;
    };
    mk(500, 0.6, 0.9);
    mk(1400, 0.8, 0.5);
    this.roarGain = ctx.createGain();
    this.roarGain.gain.value = 0;
    this.roarGain.connect(this.master);
    const rs = ctx.createBufferSource();
    rs.buffer = buf; rs.loop = true; rs.playbackRate.value = 1.1;
    const rf = ctx.createBiquadFilter(); rf.type = 'bandpass'; rf.frequency.value = 900; rf.Q.value = 0.4;
    rs.connect(rf); rf.connect(this.roarGain); rs.start();
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.master) this.master.gain.value = on ? 0.8 : 0;
  }

  // continuous crowd intensity 0..1
  setCrowd(level) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.crowdGain.gain.setTargetAtTime(0.12 + level * 0.18, t, 0.4);
  }

  roar(intensity = 1, dur = 3) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, g = this.roarGain.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(0.55 * intensity, t + 0.35);
    g.setTargetAtTime(0, t + dur * 0.6, dur * 0.35);
  }

  groan() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(900, t); f.frequency.linearRampToValueAtTime(300, t + 1.6);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.2); g.gain.linearRampToValueAtTime(0, t + 1.8);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t, Math.random()); src.stop(t + 2);
  }

  whistle() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 2950;
    const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = 3010;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 38;
    const lg = ctx.createGain(); lg.gain.value = 120;
    lfo.connect(lg); lg.connect(o.frequency); lg.connect(o2.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.12, t + 0.02);
    g.gain.setValueAtTime(0.12, t + 0.45);
    g.gain.linearRampToValueAtTime(0, t + 0.55);
    o.connect(g); o2.connect(g); g.connect(this.master);
    for (const x of [o, o2, lfo]) { x.start(t); x.stop(t + 0.6); }
  }

  thud(vol = 0.5, freq = 140) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq * 0.4, t + 0.15);
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.22);
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1200;
    const g2 = ctx.createGain(); g2.gain.setValueAtTime(vol * 0.9, t); g2.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    src.connect(f); f.connect(g2); g2.connect(this.master);
    src.start(t, Math.random() * 2); src.stop(t + 0.15);
  }

  pads() { this.thud(0.35, 220); }        // pad pop at the line
  hit() { this.thud(0.9, 110); }          // big tackle
  catchSnd() { this.thud(0.45, 320); }

  whoosh() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(600, t); f.frequency.exponentialRampToValueAtTime(2400, t + 0.25);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.05); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t, Math.random()); src.stop(t + 0.4);
  }

  hut(word = 'Hut!') {
    if (!this.enabled || !window.speechSynthesis) return;
    try {
      const u = new SpeechSynthesisUtterance(word);
      u.rate = 1.4; u.pitch = 0.8; u.volume = 0.9;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch (e) { /* ignore */ }
  }

  play(name) {
    switch (name) {
      case 'roar': this.roar(0.9, 3); break;
      case 'td': this.roar(1.2, 5); break;
      case 'cheer': this.roar(0.45, 1.8); break;
      case 'groan': this.groan(); break;
      case 'groanSoft': this.roar(0.15, 0.8); break;
    }
  }
}
