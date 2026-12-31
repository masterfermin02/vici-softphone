import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import { AudioDevices } from './audio';
import { type ConfigProblem, findProblem, parseConfig } from './config';
import { createTranslator, type Phrase } from './i18n';
import { Phone, type PhoneState } from './phone';
import { applyTheme } from './theme';
import { Tones } from './tones';

const config = parseConfig(location.search);
const t = createTranslator(config.language, config.phrases);
applyTheme(config.theme);
document.documentElement.lang = config.language.startsWith('es') ? 'es' : 'en';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const root = $('phone');
const output = $<HTMLAudioElement>('remote');
const number = $<HTMLInputElement>('number');
const volume = $<HTMLInputElement>('volume');
const hangup = $<HTMLButtonElement>('hangup');

const tones = new Tones();
const devices = new AudioDevices(output, tones.context, config.audio);
void devices.restoreSpeaker();

// --- Notices -------------------------------------------------------------

let notice: Phrase | null = null;

function showNotice(phrase: Phrase | null, action?: () => void): void {
  notice = phrase;
  $('notice').hidden = !phrase;
  if (!phrase) return;
  $('notice-text').textContent = t(phrase);
  const button = $<HTMLButtonElement>('notice-action');
  button.hidden = !action;
  button.textContent = t(phrase === 'soundBlocked' ? 'enableSound' : 'retry');
  button.onclick = action
    ? () => {
        showNotice(null);
        void tones.context.resume();
        action();
      }
    : null;
}

/** A hint that comes and goes by itself, never on top of a real problem. */
function hint(phrase: 'micSilent' | 'talkingMuted', on: boolean): void {
  if (on && !notice) showNotice(phrase);
  if (!on && notice === phrase) showNotice(null);
}

// --- Microphone level ------------------------------------------------------

const SPEECH = 0.08;
const SILENCE = 0.0005;
let silentSince = 0;
let speechWhileMuted = 0;

function onLevel(level: number): void {
  const muted = phone?.state.call?.muted ?? false;
  $('meter').style.setProperty('--level', String(Math.min(1, Math.sqrt(level))));

  // A working microphone always has some noise. Exact silence is a muted headset.
  if (level > SILENCE) silentSince = 0;
  else silentSince ||= Date.now();
  hint('micSilent', silentSince > 0 && Date.now() - silentSince > 8000 && !muted);

  speechWhileMuted = muted ? Math.max(0, speechWhileMuted + (level > SPEECH ? 2 : -1)) : 0;
  if (speechWhileMuted > 12) {
    speechWhileMuted = 30;
    hint('talkingMuted', true);
  } else if (speechWhileMuted === 0) hint('talkingMuted', false);
}

// --- Drawing ---------------------------------------------------------------

let leaveArmed = 0;
let lastPhase = 'none';

const LINK_PHRASE: Record<PhoneState['link'], Phrase> = {
  connecting: 'connecting',
  registering: 'registering',
  registered: 'registered',
  offline: 'offline',
  failed: 'regFailed',
};

function render(state: PhoneState): void {
  const { call, link, stats } = state;
  const phase = call?.phase ?? 'none';
  const inCall = phase === 'active';
  root.dataset.link = link;
  root.dataset.call = phase;
  root.dataset.muted = String(call?.muted ?? false);

  if (phase !== lastPhase) {
    if (phase === 'incoming' && !config.autoAnswer) tones.ring();
    else if (phase === 'ringing') tones.ringback(config.ringbackRegion);
    else tones.stop();
    disarmLeave();
    silentSince = speechWhileMuted = 0;
    if (!call) {
      hint('micSilent', false);
      hint('talkingMuted', false);
    }
    lastPhase = phase;
  }

  const phrases = { dialing: 'dialing', ringing: 'ringing', incoming: 'incoming' } as const;
  $('status').textContent = t(phase === 'none' || phase === 'active' ? LINK_PHRASE[link] : phrases[phase]);
  $('peer').textContent = call ? (call.isSession ? t('session') : call.peer) : t(state.canJoin ? 'notJoined' : 'idle');
  drawTimer();

  $('answer').hidden = phase !== 'incoming';
  $('join').hidden = !state.canJoin;
  hangup.hidden = !call;
  if (!leaveArmed) hangup.textContent = t(hangupPhrase(state));

  const mute = $<HTMLButtonElement>('mute');
  mute.hidden = !inCall || !config.muteButton;
  mute.setAttribute('aria-pressed', String(call?.muted ?? false));
  $('mute-label').textContent = t(call?.muted ? 'unmute' : 'mute');

  number.placeholder = t(inCall ? 'digits' : 'number');
  number.setAttribute('aria-label', number.placeholder);
  $<HTMLButtonElement>('call').hidden = call !== null;
  $<HTMLButtonElement>('call').disabled = link !== 'registered';

  const quality = $('quality');
  quality.dataset.level = stats?.level ?? 'none';
  quality.setAttribute('aria-label', stats ? `${t('quality')}: ${t(stats.level)}` : t('quality'));
  quality.title = stats ? `${t('quality')}: ${t(stats.level)}` : '';
  const ms = (value: number) => `${Math.round(value)} ms`;
  const rows: [Phrase, string][] = stats
    ? [
        ['latency', stats.latency === null ? '-' : ms(stats.latency)],
        ['jitter', ms(stats.jitter)],
        ['loss', `${stats.loss.toFixed(1)}%`],
        ['codec', stats.codec],
      ]
    : [];
  $('details').replaceChildren(
    ...rows.flatMap(([phrase, value]) => {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = t(phrase);
      detail.textContent = value;
      return [term, detail];
    }),
  );
}

function hangupPhrase({ call }: PhoneState): Phrase {
  if (call?.phase === 'incoming') return 'decline';
  if (call?.phase !== 'active') return 'cancel';
  return call.isSession ? 'leave' : 'hangup';
}

function drawTimer(): void {
  const startedAt = phone?.state.call?.startedAt;
  if (!startedAt) {
    $('timer').textContent = '';
    return;
  }
  const seconds = Math.floor((Date.now() - startedAt) / 1000);
  const two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  $('timer').textContent = `${hours ? `${hours}:` : ''}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

function disarmLeave(): void {
  clearTimeout(leaveArmed);
  leaveArmed = 0;
  hangup.classList.remove('armed');
}

// --- Controls ----------------------------------------------------------------

/** During a call a key is a tone for the other side, otherwise it is part of the number. */
function pressKey(digit: string): void {
  tones.key(digit);
  if (phone?.state.call?.phase === 'active') phone.sendDigit(digit);
  else number.value += digit;
}

async function fillDevices(): Promise<void> {
  const { mics, speakers } = await devices.list();
  const fill = (id: string, items: MediaDeviceInfo[], selected: string) => {
    const select = $<HTMLSelectElement>(id);
    select.replaceChildren(
      new Option(t('systemDefault'), ''),
      ...items.map((device) => new Option(device.label || device.deviceId.slice(0, 8), device.deviceId)),
    );
    select.value = items.some((device) => device.deviceId === selected) ? selected : '';
  };
  fill('mic', mics, devices.mic);
  fill('speaker', speakers, devices.speaker);
}

function toggleSettings(open: boolean): void {
  $('settings').hidden = !open;
  $('settings-toggle').setAttribute('aria-expanded', String(open));
  if (open) void fillDevices();
  $(open ? 'mic' : 'settings-toggle').focus();
}

function setKeypad(open: boolean): void {
  $('keypad').hidden = !open;
  $('keypad-toggle').textContent = t(open ? 'hideKeypad' : 'showKeypad');
  $('keypad-toggle').setAttribute('aria-expanded', String(open));
}

function setUpControls(): void {
  const labels: [string, Phrase][] = [
    ['answer', 'answer'], ['join', 'join'], ['call', 'call'], ['mic-label', 'microphone'],
    ['speaker-label', 'speaker'], ['speaker-note', 'speakerFixed'], ['test-sound', 'testSound'], ['settings-close', 'close'],
  ];
  for (const [id, phrase] of labels) $(id).textContent = t(phrase);
  $('settings-toggle').title = t('settings');
  $('settings-toggle').setAttribute('aria-label', t('settings'));
  volume.setAttribute('aria-label', t('volume'));
  $('extension').textContent = config.extension;
  $('extension').title = `${t('extension')} ${config.extension}`;

  $('answer').onclick = () => void phone?.answer();
  $('join').onclick = () => void phone?.join();
  $('mute').onclick = () => phone?.toggleMute();
  hangup.onclick = () => {
    const call = phone?.state.call;
    // Leaving the session by mistake drops the customer: ask for a second click.
    if (call?.isSession && call.phase === 'active' && !leaveArmed) {
      hangup.textContent = t('leaveConfirm');
      hangup.classList.add('armed');
      leaveArmed = window.setTimeout(() => {
        disarmLeave();
        if (phone) render(phone.state);
      }, 3000);
      return;
    }
    phone?.hangup();
  };

  $('volume-row').hidden = !config.volumeControl;
  volume.value = String(devices.volume);
  $('volume-value').textContent = `${devices.volume}%`;
  volume.oninput = () => {
    devices.volume = Number(volume.value);
    $('volume-value').textContent = `${volume.value}%`;
  };

  $('dial-form').hidden = !config.dialBox;
  $('dial-form').onsubmit = (event) => {
    event.preventDefault();
    if (phone?.state.call || !number.value.trim()) return;
    void phone?.dial(number.value);
    number.value = '';
  };
  // During a call the box is a second keypad: digits go out as they are typed.
  number.onbeforeinput = (event) => {
    if (phone?.state.call?.phase !== 'active' || !event.data) return;
    event.preventDefault();
    for (const digit of event.data.replace(/[^0-9*#]/g, '')) pressKey(digit);
  };

  for (const digit of '123456789*0#') {
    const key = document.createElement('button');
    key.type = 'button';
    key.textContent = digit;
    key.onclick = () => pressKey(digit);
    $('keypad').append(key);
  }
  setKeypad(config.keypad === 'on' || config.keypad === 'toggle-open');
  $('keypad-toggle').hidden = !config.keypad.startsWith('toggle');
  $('keypad-toggle').onclick = () => setKeypad(!!$('keypad').hidden);

  $('settings-toggle').onclick = () => toggleSettings(!!$('settings').hidden);
  $('settings-close').onclick = () => toggleSettings(false);
  $('settings').onkeydown = (event) => {
    if (event.key === 'Escape') toggleSettings(false);
  };
  $('test-sound').onclick = () => tones.test();
  $('speaker').toggleAttribute('disabled', !devices.canChooseSpeaker);
  $('speaker-note').hidden = devices.canChooseSpeaker;
  $<HTMLSelectElement>('mic').onchange = (event) => {
    devices.chooseMic((event.target as HTMLSelectElement).value);
    void phone?.switchMic();
  };
  $<HTMLSelectElement>('speaker').onchange = (event) => {
    devices.chooseSpeaker((event.target as HTMLSelectElement).value).catch(() => {
      // The page that embeds the phone can forbid choosing a speaker.
      $('speaker-note').hidden = false;
      void fillDevices();
    });
  };
  navigator.mediaDevices?.addEventListener('devicechange', () => {
    if (!$('settings').hidden) void fillDevices();
  });
}

// --- Start -------------------------------------------------------------------

const PROBLEM_PHRASE: Record<ConfigProblem, Phrase> = {
  credentials: 'credentials',
  'websocket-missing': 'websocketMissing',
  'websocket-invalid': 'websocketInvalid',
};

let phone: Phone | null = null;
setUpControls();

const problem = findProblem(config);
if (problem) {
  root.dataset.link = 'failed';
  $('status').textContent = t('stopped');
  $('peer').textContent = t('idle');
  $<HTMLButtonElement>('call').disabled = true;
  showNotice(PROBLEM_PHRASE[problem]);
} else {
  phone = new Phone(config, devices, output, { change: render, notice: showNotice, level: onLevel });
  render(phone.state);
  phone.start();
  setInterval(drawTimer, 500);
  addEventListener('pagehide', () => phone?.stop());
}
