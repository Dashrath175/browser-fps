// Fully procedural audio — no asset files. Noise bursts + filters + a
// generated impulse response for the compound's reverb tail.

// An AudioContext may only be created from a user gesture, and the sample data
// below is a quarter of a million Math.random/Math.pow calls — which used to be
// spent on the frame the player clicked Deploy, as a stall right where the game
// is supposed to start. Generating the samples needs no context, so prepare()
// does it in the background during loading and start() only has to hand the
// finished arrays over.
//
// The rate the samples were generated at is assumed rather than read off the
// device: at 48 kHz the two-second noise bed loops at 1.84 s and the reverb tail
// runs 1.75 s instead of 1.9 s. It is noise and a decay envelope — neither is
// audible, and it buys the whole cost being paid before the click.
const GEN_RATE = 44100;

export class Audio {
  constructor() {
    this.ok = false;
    this.muted = false;
    this.noiseData = null;
    this.irData = null;
    // Bumped when a run ends, so cues scheduled ahead of time can tell that the
    // session they belong to is over.
    this.gen = 0;
  }

  endSession() { this.gen++; }

  // Pure CPU, no context, safe to call at any time.
  prepare() {
    if (this.noiseData) return;
    const len = GEN_RATE * 2;
    const nd = new Float32Array(len);
    for (let i = 0; i < len; i++) nd[i] = Math.random() * 2 - 1;
    this.noiseData = nd;

    // reverb: exponentially decaying stereo noise
    const rlen = (GEN_RATE * 1.9) | 0;
    const ir = [new Float32Array(rlen), new Float32Array(rlen)];
    for (let c = 0; c < 2; c++) {
      const d = ir[c];
      for (let i = 0; i < rlen; i++) {
        const t = i / rlen;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.4) * (i < 700 ? i / 700 : 1);
      }
    }
    this.irData = ir;
  }

  start() {
    if (this.ok) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.prepare();   // no-op unless the loader was beaten to it
    const ctx = new AC();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.55;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.16;
    this.master.connect(limiter).connect(ctx.destination);

    // noise bed reused by every layer
    const nb = ctx.createBuffer(1, this.noiseData.length, ctx.sampleRate);
    nb.copyToChannel(this.noiseData, 0);
    this.noise = nb;

    const ir = ctx.createBuffer(2, this.irData[0].length, ctx.sampleRate);
    ir.copyToChannel(this.irData[0], 0);
    ir.copyToChannel(this.irData[1], 1);
    this.verb = ctx.createConvolver();
    this.verb.buffer = ir;
    this.verbGain = ctx.createGain();
    this.verbGain.gain.value = 0.42;
    this.verb.connect(this.verbGain).connect(this.master);

    this.ok = true;
    this.ambient();
  }

  // Between runs there is no world to be heard; the wind bed stays, because the
  // menu with it is the same menu the game opened on.
  suspend() { if (this.ok && this.ctx.state === 'running') this.ctx.suspend(); }

  resume() { if (this.ok && this.ctx.state === 'suspended') this.ctx.resume(); }

  setMuted(m) {
    this.muted = m;
    if (this.ok) this.master.gain.value = m ? 0 : 0.55;
  }

  get t() { return this.ctx.currentTime; }

  noiseSource(dur, playbackRate = 1) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.playbackRate.value = playbackRate;
    s.start(this.t, Math.random() * 1.5, dur);
    return s;
  }

  env(node, peak, attack, decay, dest = this.master, verb = 0.25) {
    const g = this.ctx.createGain();
    const t = this.t;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    node.connect(g);
    g.connect(dest);
    if (verb > 0) {
      const vg = this.ctx.createGain();
      vg.gain.value = verb;
      g.connect(vg).connect(this.verb);
    }
    return g;
  }

  // --- weapons -------------------------------------------------------------
  shot(profile = {}) {
    if (!this.ok || this.muted) return;
    const { body = 1, bright = 1, punch = 1, tail = 1, gain = 1 } = profile;
    const ctx = this.ctx, t = this.t;

    // crack: bright noise through a fast-sweeping bandpass
    const n = this.noiseSource(0.35, 1.4 * bright);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2600 * bright, t);
    bp.frequency.exponentialRampToValueAtTime(420, t + 0.09);
    bp.Q.value = 0.9;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 180;
    n.connect(bp).connect(hp);
    this.env(hp, 0.85 * gain, 0.001, 0.16 * tail, this.master, 0.5 * tail);

    // body: low thump
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(190 * body, t);
    o.frequency.exponentialRampToValueAtTime(48, t + 0.13);
    this.env(o, 0.75 * punch * gain, 0.001, 0.14, this.master, 0.2);
    o.start(t); o.stop(t + 0.3);

    // mechanical click of the action
    const c = this.noiseSource(0.05, 2.2);
    const cf = ctx.createBiquadFilter();
    cf.type = 'highpass'; cf.frequency.value = 3800;
    c.connect(cf);
    this.env(cf, 0.16 * gain, 0.001, 0.045, this.master, 0.1);
  }

  distantShot() {
    if (!this.ok || this.muted) return;
    const ctx = this.ctx, t = this.t;
    const n = this.noiseSource(0.5, 0.7);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400, t);
    lp.frequency.exponentialRampToValueAtTime(300, t + 0.25);
    n.connect(lp);
    this.env(lp, 0.30, 0.004, 0.3, this.master, 0.85);
  }

  explosion() {
    if (!this.ok || this.muted) return;
    const ctx = this.ctx, t = this.t;
    const n = this.noiseSource(1.4, 0.45);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1800, t);
    lp.frequency.exponentialRampToValueAtTime(120, t + 0.9);
    n.connect(lp);
    this.env(lp, 1.5, 0.005, 1.1, this.master, 1.0);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(90, t);
    o.frequency.exponentialRampToValueAtTime(24, t + 0.7);
    this.env(o, 1.3, 0.004, 0.75, this.master, 0.5);
    o.start(t); o.stop(t + 1.2);
  }

  impact(hard = 1) {
    if (!this.ok || this.muted) return;
    const n = this.noiseSource(0.12, 1.8);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1400 + 2400 * hard;
    f.Q.value = 2.5;
    n.connect(f);
    this.env(f, 0.16, 0.001, 0.09, this.master, 0.3);
  }

  flesh() {
    if (!this.ok || this.muted) return;
    const n = this.noiseSource(0.16, 0.7);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 700;
    n.connect(f);
    this.env(f, 0.5, 0.002, 0.12, this.master, 0.15);
  }

  click(freq = 900, dur = 0.05, vol = 0.12) {
    if (!this.ok || this.muted) return;
    const o = this.ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = freq;
    this.env(o, vol, 0.001, dur, this.master, 0.05);
    o.start(this.t); o.stop(this.t + dur + 0.05);
  }

  // The only cue spread over real time. The generation check is what stops the
  // back half of a reload arriving after the player has already quit to the
  // menu, half a second into a screen where nothing should be firing.
  reload() {
    if (!this.ok) return;
    const gen = this.gen;
    const later = (ms, f, d, v) => setTimeout(() => { if (this.gen === gen) this.click(f, d, v); }, ms);
    this.click(320, 0.05, 0.12);
    later(190, 180, 0.07, 0.14);
    later(430, 520, 0.04, 0.12);
    later(560, 760, 0.05, 0.13);
  }

  hitmarker(kill = false) {
    if (!this.ok || this.muted) return;
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(kill ? 1500 : 2100, this.t);
    if (kill) o.frequency.exponentialRampToValueAtTime(900, this.t + 0.12);
    this.env(o, 0.11, 0.001, kill ? 0.16 : 0.05, this.master, 0.05);
    o.start(this.t); o.stop(this.t + 0.3);
  }

  step(hard = 0.5) {
    if (!this.ok || this.muted) return;
    const n = this.noiseSource(0.1, 0.5 + Math.random() * 0.3);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 380 + hard * 900;
    n.connect(f);
    this.env(f, 0.09 + hard * 0.05, 0.003, 0.08, this.master, 0.18);
  }

  hurt() {
    if (!this.ok || this.muted) return;
    const o = this.ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(160, this.t);
    o.frequency.exponentialRampToValueAtTime(60, this.t + 0.25);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 500;
    o.connect(f);
    this.env(f, 0.3, 0.004, 0.28, this.master, 0.2);
    o.start(this.t); o.stop(this.t + 0.4);
  }

  waveHorn() {
    if (!this.ok || this.muted) return;
    const t = this.t;
    for (const [f, d] of [[110, 0], [138, 0.02], [82, 0.04]]) {
      const o = this.ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.linearRampToValueAtTime(0.2, t + d + 0.18);
      g.gain.setValueAtTime(0.2, t + d + 0.9);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 1.6);
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 900;
      o.connect(lp).connect(g);
      g.connect(this.master);
      const vg = this.ctx.createGain(); vg.gain.value = 0.5;
      g.connect(vg).connect(this.verb);
      o.start(t + d); o.stop(t + d + 1.8);
    }
  }

  ambient() {
    // low wind bed + slow filter drift
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    n.loop = true;
    n.playbackRate.value = 0.22;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 260;
    const g = this.ctx.createGain();
    g.gain.value = 0.06;
    n.connect(lp).connect(g).connect(this.master);
    n.start();
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lg = this.ctx.createGain();
    lg.gain.value = 120;
    lfo.connect(lg).connect(lp.frequency);
    lfo.start();
    this.windGain = g;
  }
}
