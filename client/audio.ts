const MUTE_STORAGE_KEY = 'shawarmoly_muted';

interface ToneOptions {
  freqStart: number;
  freqEnd?: number;
  type?: OscillatorType;
  duration: number;
  delay?: number;
  gain?: number;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted: boolean;

  constructor() {
    this.muted = this.readStoredMute();
  }

  private readStoredMute(): boolean {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  private writeStoredMute(value: boolean): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(MUTE_STORAGE_KEY, value ? '1' : '0');
      }
    } catch {
      // Ignore storage errors in restricted environments
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.writeStoredMute(this.muted);
    return this.muted;
  }

  private getContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') {
      return null;
    }
    try {
      if (!this.ctx) {
        const AudioCtor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtor) {
          return null;
        }
        this.ctx = new AudioCtor();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private playTone(opts: ToneOptions): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime + (opts.delay ?? 0);
    const duration = Math.max(0.02, opts.duration);
    const peakGain = opts.gain ?? 0.14;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = opts.type ?? 'triangle';
    osc.frequency.setValueAtTime(opts.freqStart, now);
    if (opts.freqEnd !== undefined && opts.freqEnd !== opts.freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  private playNoiseBurst(duration: number, filterFreq: number, delay = 0, gainAmount = 0.08): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;
    filter.Q.value = 1.4;

    const now = ctx.currentTime + delay;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainAmount, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start(now);
    source.stop(now + duration + 0.02);
  }

  /** Playful rapid wooden/plastic dice rattle pops */
  playDice(): void {
    const freqs = [290, 420, 340, 510, 380, 460];
    for (const [idx, f] of freqs.entries()) {
      this.playTone({
        freqStart: f,
        freqEnd: f * 0.72,
        type: 'triangle',
        duration: 0.045,
        delay: idx * 0.045,
        gain: 0.11,
      });
    }
    this.playNoiseBurst(0.18, 1800, 0.02, 0.05);
  }

  /** Cute bouncy cartoon pitch-slide boing */
  playHop(): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.065);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.13);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  /** Bright dual-tone brass cash register cha-ching */
  playCash(): void {
    this.playNoiseBurst(0.05, 3200, 0, 0.07);
    this.playTone({ freqStart: 1318.5, type: 'sine', duration: 0.16, delay: 0.02, gain: 0.13 });
    this.playTone({ freqStart: 1760, type: 'triangle', duration: 0.32, delay: 0.08, gain: 0.15 });
    this.playTone({ freqStart: 2637, type: 'sine', duration: 0.25, delay: 0.09, gain: 0.07 });
  }

  /** Cheerful ascending major triad chime */
  playBuy(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (const [idx, note] of notes.entries()) {
      this.playTone({
        freqStart: note,
        type: 'triangle',
        duration: 0.2,
        delay: idx * 0.065,
        gain: 0.14,
      });
    }
  }

  /** Warm hammer-pop + sizzle shimmer */
  playBuild(): void {
    this.playTone({
      freqStart: 190,
      freqEnd: 85,
      type: 'triangle',
      duration: 0.09,
      delay: 0,
      gain: 0.18,
    });
    this.playTone({
      freqStart: 240,
      freqEnd: 105,
      type: 'triangle',
      duration: 0.09,
      delay: 0.11,
      gain: 0.15,
    });
    this.playNoiseBurst(0.24, 4200, 0.14, 0.07);
    this.playTone({
      freqStart: 880,
      freqEnd: 1174.66,
      type: 'sine',
      duration: 0.18,
      delay: 0.16,
      gain: 0.1,
    });
  }

  /** Crisp paper swoosh + sparkle note */
  playCard(): void {
    this.playNoiseBurst(0.14, 2400, 0, 0.09);
    this.playTone({
      freqStart: 784,
      freqEnd: 1174.66,
      type: 'sine',
      duration: 0.18,
      delay: 0.07,
      gain: 0.12,
    });
    this.playTone({ freqStart: 1567.98, type: 'sine', duration: 0.16, delay: 0.13, gain: 0.08 });
  }

  /** Cartoon sad trombone descending wah-wah */
  playJail(): void {
    const notes = [
      { f1: 311.13, f2: 298, delay: 0, dur: 0.22 },
      { f1: 293.66, f2: 280, delay: 0.24, dur: 0.22 },
      { f1: 277.18, f2: 264, delay: 0.48, dur: 0.22 },
      { f1: 261.63, f2: 215, delay: 0.72, dur: 0.45 },
    ];
    for (const n of notes) {
      this.playTone({
        freqStart: n.f1,
        freqEnd: n.f2,
        type: 'sawtooth',
        duration: n.dur,
        delay: n.delay,
        gain: 0.08,
      });
    }
  }

  /** Crisp gavel/bell ding */
  playAuctionBid(): void {
    this.playTone({
      freqStart: 220,
      freqEnd: 120,
      type: 'triangle',
      duration: 0.055,
      delay: 0,
      gain: 0.14,
    });
    this.playTone({ freqStart: 1046.5, type: 'sine', duration: 0.22, delay: 0.02, gain: 0.13 });
  }

  /** Celebratory 5-note tycoon brass/chime arpeggio */
  playFanfare(): void {
    const notes = [523.25, 659.25, 783.99, 987.77, 1046.5];
    for (const [idx, freq] of notes.entries()) {
      const delay = idx * 0.09;
      const dur = idx === notes.length - 1 ? 0.55 : 0.22;
      this.playTone({ freqStart: freq, type: 'triangle', duration: dur, delay, gain: 0.14 });
      this.playTone({ freqStart: freq * 0.5, type: 'sawtooth', duration: dur, delay, gain: 0.05 });
    }
  }

  /** Subtle wooden tactile click */
  playClick(): void {
    this.playTone({ freqStart: 620, freqEnd: 280, type: 'triangle', duration: 0.038, gain: 0.09 });
  }

  /** Mystical ascending Hijaz-scale harp/oud arpeggio for Boon offers */
  playBoonOffer(): void {
    // D Hijaz scale: D4 -> Eb4 -> F#4 -> G4 -> A4 -> D5
    const notes = [293.66, 311.13, 369.99, 392.0, 440.0, 587.33];
    for (const [idx, freq] of notes.entries()) {
      const delay = idx * 0.065;
      const isTop = idx === notes.length - 1;
      this.playTone({
        freqStart: freq,
        type: 'triangle',
        duration: isTop ? 0.55 : 0.28,
        delay,
        gain: isTop ? 0.15 : 0.11,
      });
      this.playTone({
        freqStart: freq * 2,
        type: 'sine',
        duration: isTop ? 0.48 : 0.18,
        delay: delay + 0.01,
        gain: 0.045,
      });
    }
  }

  /** Triumphant heroic golden chord chime when claiming a Boon */
  playBoonPick(): void {
    const chord = [293.66, 440.0, 587.33, 739.99, 880.0, 1174.66];
    for (const [idx, freq] of chord.entries()) {
      this.playTone({
        freqStart: freq,
        type: idx < 2 ? 'triangle' : 'sine',
        duration: 0.45,
        delay: idx * 0.028,
        gain: idx < 2 ? 0.11 : 0.095,
      });
    }
    this.playNoiseBurst(0.08, 4200, 0.02, 0.045);
  }

  /** Punchy sizzling bass thump + bright high-pitch crit ding */
  playCrit(): void {
    this.playTone({
      freqStart: 155,
      freqEnd: 45,
      type: 'triangle',
      duration: 0.14,
      delay: 0,
      gain: 0.22,
    });
    this.playNoiseBurst(0.16, 4600, 0.01, 0.09);
    this.playTone({
      freqStart: 1567.98,
      type: 'sine',
      duration: 0.24,
      delay: 0.03,
      gain: 0.13,
    });
    this.playTone({
      freqStart: 2349.32,
      type: 'triangle',
      duration: 0.3,
      delay: 0.07,
      gain: 0.11,
    });
  }

  /** Snappy crackling descending lightning zap sweep */
  playLightning(): void {
    this.playNoiseBurst(0.08, 5200, 0, 0.11);
    this.playTone({
      freqStart: 1850,
      freqEnd: 140,
      type: 'sawtooth',
      duration: 0.22,
      delay: 0,
      gain: 0.11,
    });
    this.playTone({
      freqStart: 1180,
      freqEnd: 240,
      type: 'triangle',
      duration: 0.15,
      delay: 0.055,
      gain: 0.09,
    });
    this.playNoiseBurst(0.12, 3400, 0.06, 0.08);
  }

  /** Energetic ascending darbuka/brass double-hit fanfare for Hafla Heat */
  playHeatUp(): void {
    // Double darbuka hit
    this.playTone({
      freqStart: 190,
      freqEnd: 92,
      type: 'triangle',
      duration: 0.08,
      delay: 0,
      gain: 0.18,
    });
    this.playNoiseBurst(0.05, 2600, 0, 0.06);
    this.playTone({
      freqStart: 235,
      freqEnd: 110,
      type: 'triangle',
      duration: 0.08,
      delay: 0.11,
      gain: 0.18,
    });
    this.playNoiseBurst(0.05, 3000, 0.11, 0.07);

    // Ascending brass/chime fanfare
    const notes = [440.0, 554.37, 659.25, 880.0];
    for (const [idx, freq] of notes.entries()) {
      const delay = 0.2 + idx * 0.075;
      const dur = idx === notes.length - 1 ? 0.42 : 0.16;
      this.playTone({ freqStart: freq, type: 'triangle', duration: dur, delay, gain: 0.13 });
      this.playTone({ freqStart: freq * 0.5, type: 'sawtooth', duration: dur, delay, gain: 0.05 });
    }
  }

  /** Energetic Mario Party referee whistle / brass VS stinger + quick darbuka roll */
  playShowdownStart(): void {
    // Quick darbuka roll
    const hits = [
      { f1: 185, f2: 95, delay: 0 },
      { f1: 215, f2: 110, delay: 0.055 },
      { f1: 250, f2: 125, delay: 0.11 },
    ];
    for (const hit of hits) {
      this.playTone({
        freqStart: hit.f1,
        freqEnd: hit.f2,
        type: 'triangle',
        duration: 0.06,
        delay: hit.delay,
        gain: 0.16,
      });
      this.playNoiseBurst(0.04, 2800, hit.delay, 0.055);
    }

    // Crisp referee whistle burst
    this.playNoiseBurst(0.16, 3600, 0.14, 0.07);
    this.playTone({
      freqStart: 2580,
      freqEnd: 2920,
      type: 'sine',
      duration: 0.09,
      delay: 0.14,
      gain: 0.08,
    });
    this.playTone({
      freqStart: 2920,
      freqEnd: 2680,
      type: 'sine',
      duration: 0.11,
      delay: 0.22,
      gain: 0.085,
    });

    // Punchy brass VS stinger chord
    const stinger = [392.0, 493.88, 587.33, 783.99];
    for (const [idx, freq] of stinger.entries()) {
      const delay = 0.26 + idx * 0.02;
      this.playTone({ freqStart: freq, type: 'triangle', duration: 0.34, delay, gain: 0.11 });
      this.playTone({ freqStart: freq * 0.5, type: 'sawtooth', duration: 0.32, delay, gain: 0.04 });
    }
  }

  /** Joyful rapid arcade victory arpeggio for Showdown winners */
  playMinigameWin(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98];
    for (const [idx, freq] of notes.entries()) {
      const delay = idx * 0.055;
      const isLast = idx === notes.length - 1;
      const dur = isLast ? 0.48 : 0.14;
      this.playTone({
        freqStart: freq,
        type: 'triangle',
        duration: dur,
        delay,
        gain: isLast ? 0.15 : 0.12,
      });
      this.playTone({
        freqStart: freq * 0.5,
        type: 'sine',
        duration: dur,
        delay,
        gain: 0.06,
      });
    }
    this.playNoiseBurst(0.08, 4500, 0.28, 0.045);
  }

  /** Snappy, light percussive click/pop for slicing, catching, and pouring in mini-games */
  playMinigameTick(): void {
    this.playTone({
      freqStart: 780,
      freqEnd: 340,
      type: 'triangle',
      duration: 0.032,
      gain: 0.1,
    });
    this.playTone({
      freqStart: 1320,
      type: 'sine',
      duration: 0.024,
      delay: 0.004,
      gain: 0.055,
    });
  }
}
