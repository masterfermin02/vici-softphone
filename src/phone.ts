import { C, debug, UA, WebSocketInterface, type RTCSession } from 'jssip';
import { type AudioDevices, MicrophoneError } from './audio';
import { cleanNumber, isDialerCall, type PhoneConfig } from './config';
import type { Phrase } from './i18n';
import { type CallStats, StatsReader } from './stats';

export type LinkState = 'connecting' | 'registering' | 'registered' | 'offline' | 'failed';

export interface CallState {
  phase: 'dialing' | 'ringing' | 'incoming' | 'active';
  peer: string;
  /** The call that connects the agent to their VICIdial session. */
  isSession: boolean;
  startedAt: number;
  muted: boolean;
}

export interface PhoneState {
  link: LinkState;
  call: CallState | null;
  /** The session exists and the agent is not in it. */
  canJoin: boolean;
  stats: CallStats | null;
}

interface PhoneEvents {
  change: (state: PhoneState) => void;
  notice: (phrase: Phrase | null, retry?: () => void) => void;
  level: (level: number) => void;
}

// How long to wait for more network candidates once the first one is known.
const ICE_WAIT = 500;
const MEDIA_CONNECT_TIMEOUT = 10_000;

/** One SIP account and at most one call. Knows nothing about the page. */
export class Phone {
  readonly #ua: UA;
  #link: LinkState = 'connecting';
  #call: CallState | null = null;
  #session: RTCSession | null = null;
  #stream: MediaStream | null = null;
  #stats: CallStats | null = null;
  #statsTimer = 0;
  #joined = false;
  #rejoin = false;
  /** Set while the microphone opens, before there is a call to show. */
  #starting = false;

  constructor(
    private readonly config: PhoneConfig,
    private readonly devices: AudioDevices,
    private readonly output: HTMLAudioElement,
    private readonly events: PhoneEvents,
  ) {
    if (config.debug) debug.enable('JsSIP:*');
    else debug.disable();

    this.#ua = new UA({
      sockets: new WebSocketInterface(config.websocketUrl),
      uri: `sip:${encodeURIComponent(config.extension)}@${config.server}`,
      authorization_user: config.extension,
      password: config.password,
      display_name: config.extension,
      register_expires: 120,
      // Asterisk's chan_sip does not refresh sessions over UPDATE reliably.
      session_timers: false,
      connection_recovery_max_interval: 15,
      user_agent: 'vici-softphone',
    });

    this.#ua.on('connected', () => this.#setLink('registering'));
    this.#ua.on('disconnected', () => this.#setLink('offline'));
    this.#ua.on('registered', () => {
      this.#setLink('registered');
      this.events.notice(null);
      if (!this.#session && ((config.joinOnRegister && !this.#joined) || this.#rejoin)) void this.join();
    });
    this.#ua.on('registrationFailed', ({ response }) => {
      if (this.#link === 'offline') return;
      this.#setLink('failed');
      if (response && [401, 403, 404].includes(response.status_code)) this.events.notice('authFailed');
    });
    this.#ua.on('newRTCSession', ({ originator, session }) => {
      if (originator === 'remote') this.#receive(session);
    });
  }

  get state(): PhoneState {
    return {
      link: this.#link,
      call: this.#call,
      canJoin: this.config.sessionId !== '' && !this.#call && this.#link === 'registered',
      stats: this.#stats,
    };
  }

  start(): void {
    this.#ua.start();
  }

  /** Hangs up and unregisters. For when the page goes away. */
  stop(): void {
    this.#ua.stop();
  }

  async join(): Promise<void> {
    this.#joined = true;
    this.#rejoin = false;
    await this.#dial(this.config.sessionId, true);
  }

  async dial(input: string): Promise<void> {
    const number = cleanNumber(input);
    if (number) await this.#dial(number, number === this.config.sessionId);
  }

  async answer(): Promise<void> {
    const session = this.#session;
    if (!session || this.#call?.phase !== 'incoming' || this.#starting) return;
    const stream = await this.#openMic(() => void this.answer());
    if (!stream) return;
    if (session.isEnded()) return this.#release(stream);
    this.#stream = stream;
    session.answer({ mediaStream: stream, pcConfig: this.#pcConfig() });
  }

  hangup(): void {
    this.#rejoin = false;
    if (this.#session && !this.#session.isEnded()) this.#session.terminate();
  }

  toggleMute(): void {
    if (!this.#session || this.#call?.phase !== 'active') return;
    const muted = !this.#call.muted;
    if (muted) this.#session.mute({ audio: true });
    else this.#session.unmute({ audio: true });
    this.#update({ muted });
  }

  sendDigit(digit: string): void {
    if (!this.#session?.isEstablished()) return;
    this.#session.sendDTMF(digit, {
      // Asterisk stretches tones that arrive shorter than 80 ms, so leave some margin.
      duration: 160,
      interToneGap: 80,
      transportType: this.config.dtmf === 'info' ? C.DTMF_TRANSPORT.INFO : C.DTMF_TRANSPORT.RFC2833,
    });
  }

  /** Moves the current call to the microphone chosen in the settings. */
  async switchMic(): Promise<void> {
    const sender = this.#session?.connection?.getSenders().find((item) => item.track?.kind === 'audio');
    if (!sender || !this.#stream) return;
    const session = this.#session;
    const stream = await this.#openMic(() => void this.switchMic());
    if (!stream) return;
    if (session !== this.#session || !this.#stream) return this.#release(stream);
    const track = stream.getAudioTracks()[0];
    track.enabled = !this.#call?.muted;
    await sender.replaceTrack(track);
    this.#release(this.#stream);
    this.#stream = stream;
    this.devices.watchLevel(stream, this.events.level);
  }

  async #dial(target: string, isSession: boolean): Promise<void> {
    if (this.#session || this.#starting || this.#link !== 'registered') return;
    const stream = await this.#openMic(() => void this.#dial(target, isSession));
    if (!stream) return;
    // A call may have come in while the browser asked for the microphone.
    if (this.#session) return this.#release(stream);
    this.#stream = stream;
    this.#call = { phase: 'dialing', peer: isSession ? '' : target, isSession, startedAt: 0, muted: false };
    try {
      const session = this.#ua.call(`sip:${encodeURIComponent(target)}@${this.config.server}`, {
        mediaStream: stream,
        pcConfig: this.#pcConfig(),
      });
      this.#follow(session);
    } catch (error) {
      console.error('Call could not be placed', error);
      this.#clear();
      this.events.notice('callFailed');
    }
    this.#changed();
  }

  #receive(session: RTCSession): void {
    if (this.#session || this.#starting) {
      session.terminate({ status_code: 486, reason_phrase: 'Busy Here' });
      return;
    }
    const user = session.remote_identity?.uri.user ?? '';
    const name = session.remote_identity?.display_name ?? '';
    const isSession = isDialerCall(user, name);
    this.#call = {
      phase: 'incoming',
      peer: isSession ? '' : name && name !== user ? `${name} (${user})` : user,
      isSession,
      startedAt: 0,
      muted: false,
    };
    this.#follow(session);
    this.#changed();
    if (this.config.autoAnswer) void this.answer();
  }

  #follow(session: RTCSession): void {
    this.#session = session;
    const mine = (handler: () => void) => () => {
      if (this.#session === session) handler();
    };
    let iceTimer = 0;
    session.on('icecandidate', ({ ready }) => {
      iceTimer ||= window.setTimeout(ready, ICE_WAIT);
    });
    // Incoming calls create the connection in answer(), outgoing ones may have it already.
    session.on('peerconnection', ({ peerconnection }) => this.#watchMedia(session, peerconnection));
    if (session.connection) this.#watchMedia(session, session.connection);

    session.on('progress', ({ originator }) => {
      if (originator === 'remote') mine(() => this.#update({ phase: 'ringing' }))();
    });
    session.on('accepted', mine(() => {
      this.events.notice(null);
      this.#update({ phase: 'active', startedAt: Date.now() });
      if (this.#stream) this.devices.watchLevel(this.#stream, this.events.level);
      this.#watchStats(session);
    }));
    session.on('ended', mine(() => {
      this.#clear();
      this.#changed();
    }));
    session.on('failed', ({ originator, cause }) => mine(() => {
      const wasIncoming = this.#call?.phase === 'incoming';
      this.#clear();
      this.#changed();
      const phrase = failurePhrase(cause);
      if (originator !== 'local' && phrase && !wasIncoming) this.events.notice(phrase);
      else if (cause === C.causes.WEBRTC_ERROR || cause === C.causes.BAD_MEDIA_DESCRIPTION) this.events.notice('badMedia');
    })());
  }

  #watchMedia(session: RTCSession, connection: RTCPeerConnection): void {
    connection.addEventListener('track', ({ track }) => {
      this.output.srcObject = new MediaStream([track]);
      this.playRemote();
    });
    let connected = false;
    let timer = 0;
    const lost = () => {
      if (this.#session !== session || session.isEnded()) return;
      const wasSession = this.#call?.isSession ?? false;
      session.terminate();
      this.events.notice(connected ? 'mediaLost' : 'noAudioPath');
      // Only a call that worked is worth repeating without asking the agent.
      if (connected && wasSession && this.config.joinOnRegister) {
        this.#rejoin = true;
        if (this.#link === 'registered') void this.join();
      }
    };
    connection.addEventListener('connectionstatechange', () => {
      if (connection.connectionState === 'connected') {
        connected = true;
        clearTimeout(timer);
      } else if (connection.connectionState === 'failed') {
        clearTimeout(timer);
        lost();
      }
    });
    session.on('accepted', () => {
      if (!connected) timer = window.setTimeout(lost, MEDIA_CONNECT_TIMEOUT);
    });
    const done = () => clearTimeout(timer);
    session.on('ended', done);
    session.on('failed', done);
  }

  playRemote(): void {
    this.output.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        this.events.notice('soundBlocked', () => this.playRemote());
      }
    });
  }

  #watchStats(session: RTCSession): void {
    const reader = new StatsReader();
    this.#statsTimer = window.setInterval(async () => {
      const connection = session.connection;
      if (!connection) return;
      const stats = reader.read(await connection.getStats());
      if (this.#session !== session) return;
      this.#stats = stats;
      this.#changed();
    }, 2000);
  }

  async #openMic(retry: () => void): Promise<MediaStream | null> {
    this.#starting = true;
    try {
      return await this.devices.open();
    } catch (error) {
      this.events.notice(error instanceof MicrophoneError ? error.phrase : 'micBusy', retry);
      return null;
    } finally {
      this.#starting = false;
    }
  }

  #pcConfig(): RTCConfiguration {
    const { stunServer } = this.config;
    return { iceServers: stunServer ? [{ urls: stunServer }] : [] };
  }

  #clear(): void {
    clearInterval(this.#statsTimer);
    this.devices.stopLevel();
    if (this.#stream) this.#release(this.#stream);
    this.output.srcObject = null;
    this.#stream = null;
    this.#session = null;
    this.#call = null;
    this.#stats = null;
  }

  #release(stream: MediaStream): void {
    for (const track of stream.getTracks()) track.stop();
  }

  #setLink(link: LinkState): void {
    this.#link = link;
    this.#changed();
  }

  #update(change: Partial<CallState>): void {
    if (!this.#call) return;
    this.#call = { ...this.#call, ...change };
    this.#changed();
  }

  #changed(): void {
    this.events.change(this.state);
  }
}

function failurePhrase(cause: string): Phrase | null {
  switch (cause) {
    case C.causes.CANCELED: return null;
    case C.causes.BUSY: return 'busy';
    case C.causes.NO_ANSWER:
    case C.causes.REQUEST_TIMEOUT: return 'noAnswer';
    case C.causes.NOT_FOUND: return 'notFound';
    case C.causes.INCOMPATIBLE_SDP:
    case C.causes.BAD_MEDIA_DESCRIPTION: return 'badMedia';
    default: return 'callFailed';
  }
}
