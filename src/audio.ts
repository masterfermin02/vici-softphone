import type { PhoneConfig } from './config';
import type { Phrase } from './i18n';

const STORE = 'vici-softphone';

interface Preferences { mic?: string; speaker?: string; volume?: number }

function load(): Preferences {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

export class MicrophoneError extends Error {
  constructor(readonly phrase: Phrase) {
    super(phrase);
  }
}

/** Microphone, speaker and level metering, with the choices kept in the browser. */
export class AudioDevices {
  #preferences = load();
  #meter: { stop: () => void } | null = null;

  constructor(
    private readonly output: HTMLAudioElement,
    private readonly context: AudioContext,
    private readonly processing: PhoneConfig['audio'],
  ) {
    output.volume = (this.#preferences.volume ?? 100) / 100;
  }

  get mic(): string { return this.#preferences.mic ?? ''; }
  get speaker(): string { return this.#preferences.speaker ?? ''; }
  get volume(): number { return Math.round(this.output.volume * 100); }
  get canChooseSpeaker(): boolean { return 'setSinkId' in this.output; }

  set volume(percent: number) {
    this.output.volume = percent / 100;
    this.#save({ volume: percent });
  }

  async open(): Promise<MediaStream> {
    if (!navigator.mediaDevices) throw new MicrophoneError('insecure');
    const request = (deviceId?: string) =>
      navigator.mediaDevices.getUserMedia({
        audio: { ...this.processing, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
      });
    try {
      try {
        return await request(this.mic);
      } catch (error) {
        // The chosen headset is unplugged: fall back to the default one.
        const gone = error instanceof DOMException && ['OverconstrainedError', 'NotFoundError'].includes(error.name);
        if (!this.mic || !gone) throw error;
        return await request();
      }
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') throw new MicrophoneError('micBlocked');
      if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new MicrophoneError('micMissing');
      throw new MicrophoneError('micBusy');
    }
  }

  chooseMic(deviceId: string): void {
    this.#save({ mic: deviceId });
  }

  async chooseSpeaker(deviceId: string): Promise<void> {
    await this.#setSink(deviceId);
    this.#save({ speaker: deviceId });
  }

  /** Applies the saved speaker. A missing one leaves the system default. */
  async restoreSpeaker(): Promise<void> {
    if (this.speaker) await this.#setSink(this.speaker).catch(() => undefined);
  }

  async list(): Promise<{ mics: MediaDeviceInfo[]; speakers: MediaDeviceInfo[] }> {
    const devices = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
    // Before permission is given the ids are empty; "default" repeats a real device.
    const real = devices.filter((device) => device.deviceId && device.deviceId !== 'default');
    return {
      mics: real.filter((device) => device.kind === 'audioinput'),
      speakers: real.filter((device) => device.kind === 'audiooutput'),
    };
  }

  /** Reports the microphone level (0 to 1) even while the call is muted. */
  watchLevel(stream: MediaStream, report: (level: number) => void): void {
    this.stopLevel();
    const track = stream.getAudioTracks()[0]?.clone();
    if (!track) return;
    track.enabled = true;
    void this.context.resume();
    const source = this.context.createMediaStreamSource(new MediaStream([track]));
    const analyser = this.context.createAnalyser();
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      if (this.context.state !== 'running') return;
      analyser.getFloatTimeDomainData(samples);
      report(samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0));
    }, 100);
    this.#meter = {
      stop: () => {
        clearInterval(timer);
        source.disconnect();
        track.stop();
      },
    };
  }

  stopLevel(): void {
    this.#meter?.stop();
    this.#meter = null;
  }

  async #setSink(deviceId: string): Promise<void> {
    await this.output.setSinkId?.(deviceId);
    // Rings and key tones follow the call where the browser supports it.
    const context = this.context as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    await context.setSinkId?.(deviceId);
  }

  #save(change: Preferences): void {
    this.#preferences = { ...this.#preferences, ...change };
    try {
      localStorage.setItem(STORE, JSON.stringify(this.#preferences));
    } catch {
      // Private windows can refuse storage: the choice lasts until the page closes.
    }
  }
}
