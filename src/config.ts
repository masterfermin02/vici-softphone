/**
 * Reads what VICIdial puts in the web phone URL.
 *
 * vicidial.php builds the URL with every value in base64. Most settings travel
 * in `options`, a list of flags joined by "--". The settings container, when the
 * phone has one, is always the last flag and holds "key:value" lines joined by
 * a literal backslash + n.
 */
export type KeypadMode = 'on' | 'off' | 'toggle-open' | 'toggle-closed';

export interface PhoneConfig {
  extension: string;
  password: string;
  server: string;
  websocketUrl: string;
  /** Conference the agent belongs to, empty when VICIdial did not send one. */
  sessionId: string;
  /** Call the session as soon as the phone registers. */
  joinOnRegister: boolean;
  autoAnswer: boolean;
  keypad: KeypadMode;
  dialBox: boolean;
  muteButton: boolean;
  volumeControl: boolean;
  debug: boolean;
  audio: { autoGainControl: boolean; echoCancellation: boolean; noiseSuppression: boolean };
  ringbackRegion: 'na' | 'eu' | 'uk';
  dtmf: 'rtp' | 'info';
  stunServer: string;
  theme: 'light' | 'dark' | 'auto';
  language: string;
  /** lang* phrases of the settings container, by key. */
  phrases: Record<string, string>;
}

export type ConfigProblem = 'credentials' | 'websocket-missing' | 'websocket-invalid';

function decode(value: string | null): string {
  if (!value) return '';
  try {
    // URLSearchParams turns the "+" of unescaped base64 into a space.
    const binary = atob(value.replace(/ /g, '+'));
    return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))).trim();
  } catch {
    return '';
  }
}

export function parseSettings(raw: string): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const line of raw.split(/\\n|\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const key = line.slice(0, colon).trim();
    settings[key] = line.slice(colon + 1).trim().replace(/^"(.*)"$/, '$1');
  }
  return settings;
}

export function parseConfig(search: string): PhoneConfig {
  const query = new URLSearchParams(search);
  const options = decode(query.get('options'));

  // The settings go last and may contain "--" themselves: cut them off first.
  const cut = options.indexOf('--SETTINGS');
  const flags = (cut < 0 ? options : options.slice(0, cut)).split('--');
  const settings = parseSettings(cut < 0 ? '' : options.slice(cut + '--SETTINGS'.length));

  const has = (flag: string) => flags.includes(flag);
  const value = (prefix: string) =>
    flags.find((flag) => flag.startsWith(prefix))?.slice(prefix.length) ?? '';
  const enabled = (key: string, fallback: boolean) =>
    settings[key] === undefined || settings[key] === '' ? fallback : settings[key] === '1';
  const oneOf = <T extends string>(candidate: string | undefined, allowed: readonly T[], fallback: T): T =>
    allowed.find((item) => item === candidate?.toLowerCase()) ?? fallback;

  let keypad: KeypadMode = 'on';
  if (has('DIALPAD_N')) keypad = 'off';
  else if (has('DIALPAD_TOGGLE')) keypad = 'toggle-open';
  else if (has('DIALPAD_OFF_TOGGLE')) keypad = 'toggle-closed';

  const sessionId = value('SESSION');
  return {
    extension: decode(query.get('phone_login')),
    password: decode(query.get('phone_pass')),
    server: decode(query.get('server_ip')),
    websocketUrl: value('WEBSOCKETURL'),
    sessionId,
    joinOnRegister: sessionId !== '' && enabled('dialRegExten', false),
    autoAnswer: has('AUTOANSWER_Y'),
    keypad,
    dialBox: !has('DIALBOX_N'),
    muteButton: !has('MUTE_N'),
    volumeControl: !has('VOLUME_N'),
    debug: has('DEBUG'),
    audio: {
      autoGainControl: enabled('autoGain', true),
      echoCancellation: enabled('echoCan', true),
      noiseSuppression: enabled('noiseSup', true),
    },
    ringbackRegion: oneOf(settings.progReg, ['na', 'eu', 'uk'] as const, 'na'),
    dtmf: oneOf(settings.dtmfMode, ['rtp', 'info'] as const, 'rtp'),
    stunServer: settings.stunServer ?? '',
    // The layout field of the phone doubles as a quick way to pick the theme.
    theme: oneOf(settings.theme ?? value('WEBPHONELAYOUT'), ['light', 'dark', 'auto'] as const, 'light'),
    language: (settings.language ?? '').toLowerCase(),
    phrases: Object.fromEntries(
      Object.entries(settings).filter(([key, text]) => /^lang[A-Z]/.test(key) && text !== ''),
    ),
  };
}

export function findProblem(config: PhoneConfig): ConfigProblem | null {
  if (!config.extension || !config.server) return 'credentials';
  if (!config.websocketUrl) return 'websocket-missing';
  try {
    const { protocol } = new URL(config.websocketUrl);
    return protocol === 'wss:' || protocol === 'ws:' ? null : 'websocket-invalid';
  } catch {
    return 'websocket-invalid';
  }
}

/** Keeps what can be part of an extension or phone number, '' when nothing is left. */
export function cleanNumber(input: string): string {
  return input.replace(/[^0-9A-Za-z*#+_]/g, '');
}

/** VICIdial's own calls carry an internal id such as "S2612310259018600051" as the caller. */
export function isDialerCall(user: string, name: string): boolean {
  return [user, name].some((text) => /^[A-Za-z]{1,8}\d{9,}/.test(text));
}
