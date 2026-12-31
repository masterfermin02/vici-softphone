/** Key, ringing and ringback tones, generated so there are no sound files to serve. */
const KEYS = '123456789*0#';
const ROWS = [697, 770, 852, 941];
const COLUMNS = [1209, 1336, 1477];

// Frequencies, then seconds on and off, repeated.
const RINGBACK = {
  na: { tones: [440, 480], pattern: [2, 4] },
  eu: { tones: [425], pattern: [1, 4] },
  uk: { tones: [400, 450], pattern: [0.4, 0.2, 0.4, 2] },
};

export class Tones {
  readonly context = new AudioContext();
  #stopLoop: (() => void) | null = null;

  key(digit: string): void {
    const index = KEYS.indexOf(digit);
    if (index < 0) return;
    this.#play([ROWS[Math.floor(index / 3)], COLUMNS[index % 3]], 0, 0.12, 0.06);
  }

  test(): void {
    void this.context.resume();
    [523, 659, 784].forEach((tone, i) => this.#play([tone], i * 0.18, 0.16, 0.15));
  }

  ring(): void {
    this.#loop([480, 620], [0.4, 0.2, 0.4, 2], 0.12);
  }

  ringback(region: keyof typeof RINGBACK): void {
    this.#loop(RINGBACK[region].tones, RINGBACK[region].pattern, 0.06);
  }

  stop(): void {
    this.#stopLoop?.();
    this.#stopLoop = null;
  }

  #loop(tones: number[], pattern: number[], volume: number): void {
    this.stop();
    void this.context.resume();
    const playing = new Set<OscillatorNode>();
    const length = pattern.reduce((sum, part) => sum + part, 0);
    const cycle = () => {
      let at = 0;
      pattern.forEach((seconds, i) => {
        if (i % 2 === 0) {
          for (const oscillator of this.#play(tones, at, seconds, volume)) {
            playing.add(oscillator);
            oscillator.addEventListener('ended', () => playing.delete(oscillator));
          }
        }
        at += seconds;
      });
    };
    cycle();
    const timer = setInterval(cycle, length * 1000);
    this.#stopLoop = () => {
      clearInterval(timer);
      for (const oscillator of playing) oscillator.stop();
    };
  }

  #play(tones: number[], delay: number, seconds: number, volume: number): OscillatorNode[] {
    const start = this.context.currentTime + delay;
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.01);
    gain.gain.setValueAtTime(volume, start + seconds - 0.01);
    gain.gain.linearRampToValueAtTime(0, start + seconds);
    gain.connect(this.context.destination);
    return tones.map((frequency) => {
      const oscillator = new OscillatorNode(this.context, { frequency });
      oscillator.connect(gain);
      oscillator.start(start);
      oscillator.stop(start + seconds);
      return oscillator;
    });
  }
}
