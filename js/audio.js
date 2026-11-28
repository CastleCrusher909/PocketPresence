// All sound is synthesized with Web Audio: no asset files needed.
// Two buses: sound effects (this.master, which every effect below plays into) and music.
// No crowd noise: the looping crowd bed, roars and groans were filtered noise that sounded
// like a fan running, so they're gone (2026-11-28). Big plays get a stinger instead.
const N = (n) => 440 * Math.pow(2, (n - 69) / 12);   // MIDI note -> Hz
const BAR = 2;                                         // every music bar is 2 seconds
const BARS_PER_TRACK = 16;                             // ~32 s per track, then the next one
const MUSIC_LEVEL = { menu: 0.55, idle: 0.32, live: 0.1 };

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.sfxOn = true;
    this.musicOn = true;
    this.musicScene = 'menu';
    this.lastStinger = -1;
  }

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.out = ctx.createGain();
    this.out.gain.value = 0.8;
    this.out.connect(ctx.destination);
    this.master = ctx.createGain();                 // sound effects bus
    this.master.gain.value = this.sfxOn ? 1 : 0;
    this.master.connect(this.out);
    this.musicBus = ctx.createGain();               // on/off switch for music
    this.musicBus.gain.value = this.musicOn ? 1 : 0;
    this.musicBus.connect(this.out);
    this.musicDuck = ctx.createGain();              // level by scene (menu / between plays / live play)
    this.musicDuck.gain.value = MUSIC_LEVEL[this.musicScene];
    this.musicDuck.connect(this.musicBus);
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
    const wb = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);   // white noise for drums
    const wd = wb.getChannelData(0);
    for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
    this.white = wb;
    this.startMusic();
  }

  // ---------- switches ----------
  setSfx(on) {
    this.sfxOn = on;
    if (this.master) this.master.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.02);
    if (!on && window.speechSynthesis) try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  }
  setMusic(on) {
    this.musicOn = on;
    if (this.musicBus) this.musicBus.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.05);
  }
  // 'menu' | 'idle' (between plays) | 'live' (ball in play: music sits way down)
  setMusicScene(scene) {
    if (scene === this.musicScene) return;
    this.musicScene = scene;
    if (this.musicDuck && !this.ducked) this.musicDuck.gain.setTargetAtTime(MUSIC_LEVEL[scene], this.ctx.currentTime, 0.4);
  }

  // ---------- synth helpers ----------
  tone(dest, type, f, t, dur, vol, f2) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
  }
  chord(dest, type, notes, t, dur, vol) { for (const n of notes) this.tone(dest, type, N(n), t, dur, vol); }
  hiss(dest, t, dur, vol, type, freq) {
    const ctx = this.ctx, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = this.white; f.type = type; f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(dest); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
  }
  kick(dest, t, vol = 0.9) { this.tone(dest, 'sine', 150, t, 0.25, vol, 40); }
  snare(dest, t, vol = 0.5) { this.hiss(dest, t, 0.15, vol, 'highpass', 1500); }
  hat(dest, t) { this.hiss(dest, t, 0.04, 0.15, 'highpass', 7000); }

  // ---------- music: four tracks, each one 2-second bar that loops, played in turn ----------
  startMusic() {
    const d = () => this.musicDuck;
    this.tracks = [
      // drumline: marching snare cadence and bass drum
      (t) => {
        const b = 0.25;
        for (let i = 0; i < 8; i++) {
          const x = t + i * b;
          if (i % 4 === 0) this.kick(d(), x);
          this.snare(d(), x, i % 2 ? 0.25 : 0.5);
          this.snare(d(), x + b / 2, 0.2);
        }
        this.tone(d(), 'sawtooth', N(43), t, 0.9, 0.08);
      },
      // broadcast anthem: brass chords and timpani
      (t) => {
        [[55, 59, 62], [60, 64, 67], [62, 66, 69], [60, 64, 67]].forEach((c, i) => {
          this.chord(d(), 'sawtooth', c, t + i * 0.5, 0.45, 0.05);
          this.tone(d(), 'sine', N(c[0] - 24), t + i * 0.5, 0.5, 0.5, N(c[0] - 26));
        });
      },
      // chill beat: soft keys, light drums
      (t) => {
        [[57, 60, 64], [53, 57, 60]].forEach((c, i) => this.chord(d(), 'sine', c, t + i, 1, 0.07));
        for (let i = 0; i < 8; i++) { this.hat(d(), t + i * 0.25); if (i % 4 === 0) this.kick(d(), t + i * 0.25); }
        this.snare(d(), t + 0.5, 0.2); this.snare(d(), t + 1.5, 0.2);
      },
      // retro arcade: chiptune melody and bass
      (t) => {
        [72, 76, 79, 76, 74, 77, 81, 77].forEach((n, i) => this.tone(d(), 'square', N(n), t + i * 0.25, 0.2, 0.06));
        [48, 48, 53, 55].forEach((n, i) => this.tone(d(), 'triangle', N(n), t + i * 0.5, 0.45, 0.2));
      },
    ];
    this.track = Math.floor(Math.random() * this.tracks.length);
    this.bar = 0;
    this.nextBar = this.ctx.currentTime + 0.1;
    // schedule a bar ahead; skip silently past gaps (background tabs throttle timers)
    this.musicTimer = setInterval(() => {
      const now = this.ctx.currentTime;
      if (this.nextBar < now) this.nextBar = now + 0.05;
      while (this.nextBar < now + 0.6) {
        if (this.musicOn) this.tracks[this.track](this.nextBar);
        this.nextBar += BAR;
        if (++this.bar >= BARS_PER_TRACK) { this.bar = 0; this.track = (this.track + 1) % this.tracks.length; }
      }
    }, 200);
  }

  // ---------- big-play stingers (one of four, never the same twice in a row) ----------
  stinger(big = false) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime + 0.03, m = this.master;
    let i = Math.floor(Math.random() * 4);
    if (i === this.lastStinger) i = (i + 1) % 4;
    this.lastStinger = i;
    const v = big ? 1 : 0.8;
    if (i === 0) {          // stadium horn
      for (const f of [N(38), N(38) * 1.005, N(50)]) {
        const o = ctx.createOscillator(), g = ctx.createGain(), l = ctx.createBiquadFilter();
        o.type = 'sawtooth'; o.frequency.value = f; l.type = 'lowpass'; l.frequency.value = 900;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.2 * v, t + 0.08);
        g.gain.setValueAtTime(0.2 * v, t + 1.3); g.gain.linearRampToValueAtTime(0, t + 1.7);
        o.connect(l); l.connect(g); g.connect(m); o.start(t); o.stop(t + 1.8);
      }
    } else if (i === 1) {   // brass fanfare
      [60, 64, 67].forEach((n, k) => this.chord(m, 'sawtooth', [n, n + 12], t + k * 0.12, 0.15, 0.06 * v));
      this.chord(m, 'sawtooth', [72, 76, 79], t + 0.36, 1.1, 0.07 * v);
      this.tone(m, 'sine', N(36), t + 0.36, 0.8, 0.6 * v, N(34));
    } else if (i === 2) {   // drum hit and crash
      this.kick(m, t, v); this.kick(m, t + 0.12, v);
      this.tone(m, 'sine', 90, t + 0.24, 0.7, v, 35);
      this.hiss(m, t + 0.24, 1.6, 0.4 * v, 'highpass', 4000);
      this.snare(m, t + 0.24, 0.6 * v);
    } else {                // arcade power-up
      [60, 64, 67, 72, 76, 79, 84].forEach((n, k) => this.tone(m, 'square', N(n), t + k * 0.06, 0.12, 0.07 * v));
      this.chord(m, 'square', [84, 88], t + 0.45, 0.5, 0.05 * v);
    }
    // music steps back while the stinger plays
    if (this.musicDuck) {
      const g = this.musicDuck.gain;
      this.ducked = true;
      g.cancelScheduledValues(t); g.setTargetAtTime(0.05, t, 0.05);
      g.setTargetAtTime(MUSIC_LEVEL[this.musicScene], t + 1.8, 0.5);
      clearTimeout(this.duckTimer);
      this.duckTimer = setTimeout(() => { this.ducked = false; }, 2500);
    }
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
    if (!this.sfxOn || !window.speechSynthesis) return;
    try {
      const u = new SpeechSynthesisUtterance(word);
      u.rate = 1.4; u.pitch = 0.8; u.volume = 0.9;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch (e) { /* ignore */ }
  }

  // outcome sounds from the rules: only big plays make a sound now (cheers and groans were crowd noise)
  play(name) {
    if (name === 'td') this.stinger(true);
    else if (name === 'roar') this.stinger(false);
  }
}
