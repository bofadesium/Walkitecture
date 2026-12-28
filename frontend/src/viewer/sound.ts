/**
 * Walkthrough sounds, made on the fly with the Web Audio API (no audio files to download or license):
 * a latch click with a soft swing for doors, and quiet footsteps while you walk, on the desktop and in a headset.
 *
 * Browsers only start audio after a click or key press; the first sound after one resumes the context.
 */
export class WalkSounds {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  /** Meters walked since the last footstep. */
  private stride = 0;
  private alternate = false;
  muted = false;

  /** Stride between footsteps (m), a relaxed walk. */
  private static readonly STEP = 0.75;

  private audio(): { ctx: AudioContext; out: GainNode; noise: AudioBuffer } | null {
    if (this.muted || typeof window === "undefined") return null;
    try {
      if (!this.context) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        this.context = new Ctor();
        this.master = this.context.createGain();
        this.master.gain.value = 0.5;
        this.master.connect(this.context.destination);
        // Half a second of white noise, shaped by filters into thumps and swishes.
        const length = Math.floor(this.context.sampleRate * 0.5);
        this.noise = this.context.createBuffer(1, length, this.context.sampleRate);
        const data = this.noise.getChannelData(0);
        for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
      }
      if (this.context.state === "suspended") void this.context.resume();
      return { ctx: this.context, out: this.master!, noise: this.noise! };
    } catch {
      return null;
    }
  }

  /** A burst of filtered noise: `freq` sets the color, `length` (s) and `level` the size. */
  private burst(at: number, freq: number, q: number, length: number, level: number, type: BiquadFilterType = "bandpass"): void {
    const audio = this.audio();
    if (!audio) return;
    const { ctx, out, noise } = audio;
    const source = ctx.createBufferSource();
    source.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    const start = ctx.currentTime + at;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + Math.min(0.01, length / 4));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    source.connect(filter).connect(gain).connect(out);
    source.start(start, Math.random() * 0.2, length + 0.05);
  }

  /** Door: a latch click, then the leaf's swish (opening) or a soft thud as it meets the frame (closing). */
  door(open: boolean): void {
    if (open) {
      this.burst(0, 2800, 8, 0.05, 0.5);
      this.burst(0.06, 500, 0.8, 0.45, 0.12, "lowpass");
    } else {
      this.burst(0, 450, 0.8, 0.35, 0.1, "lowpass");
      this.burst(0.33, 160, 1.5, 0.12, 0.6, "lowpass");
      this.burst(0.34, 2400, 8, 0.04, 0.35);
    }
  }

  /** A plain tone, for the few sounds that have a pitch. */
  private tone(at: number, freq: number, length: number, level: number, type: OscillatorType): void {
    const audio = this.audio();
    if (!audio) return;
    const { ctx, out } = audio;
    const source = ctx.createOscillator();
    source.type = type;
    source.frequency.value = freq;
    const gain = ctx.createGain();
    const start = ctx.currentTime + at;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    source.connect(gain).connect(out);
    source.start(start);
    source.stop(start + length + 0.05);
  }

  /** Something on the list is done: a pencil's tick. */
  tick(): void {
    this.burst(0, 3600, 2.5, 0.05, 0.22);
    this.burst(0.07, 2900, 2, 0.12, 0.3);
  }

  /** A rubber stamp coming down on a pile of paper on a wooden table. */
  stamp(): void {
    this.burst(0, 110, 1, 0.22, 0.95, "lowpass");
    this.burst(0.005, 900, 1.2, 0.07, 0.4);
  }

  /** What the stamp comes to, just after it: a cash drawer and its bell, or two steps down for a lost life. */
  settled(kind: "paid" | "failed" | "practice"): void {
    if (kind === "paid") {
      this.burst(0.75, 420, 1, 0.14, 0.4, "lowpass");
      this.burst(0.8, 3800, 4, 0.05, 0.3);
      this.tone(0.86, 1568, 0.45, 0.08, "triangle");
      this.tone(0.95, 2093, 0.8, 0.09, "triangle");
    } else if (kind === "failed") {
      this.tone(0.75, 311, 0.2, 0.1, "triangle");
      this.tone(0.97, 220, 0.5, 0.1, "triangle");
    }
  }

  /** Something is put down on a wooden floor. */
  putDown(): void {
    this.burst(0, 170, 1.2, 0.13, 0.5, "lowpass");
    this.burst(0.004, 1100, 1.5, 0.045, 0.16);
  }

  /** It can't go there. */
  refuse(): void {
    this.tone(0, 196, 0.09, 0.07, "triangle");
    this.tone(0.1, 165, 0.12, 0.07, "triangle");
  }

  /** One pulse of a fire alarm: call again for as long as it rings. */
  alarm(): void {
    this.tone(0, 880, 0.22, 0.09, "triangle");
    this.tone(0.26, 660, 0.22, 0.09, "triangle");
  }

  /** Call every frame with the distance walked (m) since the last frame; plays a footstep every stride. */
  walked(meters: number): void {
    if (meters <= 0 || meters > 1) return; // a jump (spawn, exit from the headset) is not a step
    this.stride += meters;
    if (this.stride < WalkSounds.STEP) return;
    this.stride = 0;
    this.alternate = !this.alternate;
    this.burst(0, this.alternate ? 220 : 190, 1.2, 0.09, 0.22, "lowpass");
    this.burst(0.005, 1500, 2, 0.05, 0.04);
  }

  dispose(): void {
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }
}
