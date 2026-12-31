import { describe, expect, it } from 'vitest';
import { cleanNumber, findProblem, isDialerCall, parseConfig } from '../../src/config';
import { createTranslator } from '../../src/i18n';
import { rate, StatsReader } from '../../src/stats';

const b64 = (text: string) => Buffer.from(text).toString('base64');

/** The same URL vicidial.php builds, repeated phone_login included. */
function vicidialUrl(options: string, login = 'gs102', pass = 'S3cret>>>???') {
  return `?phone_login=${b64(login)}&phone_login=${b64(login)}&phone_pass=${b64(pass)}&server_ip=${b64('10.0.0.5')}`
    + `&callerid=${b64('')}&protocol=${b64('SIP')}&codecs=${b64('ulaw')}&options=${b64(options)}&system_key=`;
}

const FULL = 'INITIAL_LOAD--DIALPAD_OFF_TOGGLE--AUTOANSWER_Y--DIALBOX_N--MUTE_Y--VOLUME_N'
  + '--WEBSOCKETURLwss://dialer.example.com:8089/ws--WEBPHONELAYOUTdark--SESSION8600051'
  + '--SETTINGSautoGain:0\\nechoCan:1\\ndialRegExten:1\\nprogReg:uk\\nstunServer:stun:stun.example.com:3478\\nlangRinging:"Sonando -- espere"\\n';

describe('parseConfig', () => {
  it('reads everything vicidial.php sends', () => {
    expect(parseConfig(vicidialUrl(FULL))).toMatchObject({
      extension: 'gs102',
      password: 'S3cret>>>???',
      server: '10.0.0.5',
      websocketUrl: 'wss://dialer.example.com:8089/ws',
      sessionId: '8600051',
      joinOnRegister: true,
      autoAnswer: true,
      keypad: 'toggle-closed',
      dialBox: false,
      muteButton: true,
      volumeControl: false,
      theme: 'dark',
      ringbackRegion: 'uk',
      stunServer: 'stun:stun.example.com:3478',
      audio: { autoGainControl: false, echoCancellation: true, noiseSuppression: true },
      phrases: { langRinging: 'Sonando -- espere' },
    });
  });

  it('has defaults that work without a settings container', () => {
    const config = parseConfig(vicidialUrl('INITIAL_LOAD--WEBSOCKETURLwss://a.example/ws--SESSION8600051'));
    expect(config).toMatchObject({ joinOnRegister: false, autoAnswer: false, keypad: 'on', dtmf: 'rtp', theme: 'light' });
    expect(findProblem(config)).toBeNull();
  });

  it('survives a URL with nothing or garbage in it', () => {
    expect(findProblem(parseConfig(''))).toBe('credentials');
    expect(findProblem(parseConfig('?phone_login=%%%&options=!!'))).toBe('credentials');
  });

  it('names the web socket mistakes', () => {
    expect(findProblem(parseConfig(vicidialUrl('INITIAL_LOAD')))).toBe('websocket-missing');
    expect(findProblem(parseConfig(vicidialUrl('--WEBSOCKETURLhttps://a.example/ws')))).toBe('websocket-invalid');
  });
});

it('recognises the calls VICIdial places to the agent', () => {
  expect(isDialerCall('S2612310259018600051', '')).toBe(true);
  expect(isDialerCall('0000000000', 'ACagcW17356139506666')).toBe(true);
  expect(isDialerCall('8095551234', 'Ana Perez')).toBe(false);
});

it('cleans pasted numbers', () => {
  expect(cleanNumber(' +1 (809) 555-1234 ')).toBe('+18095551234');
});

it('keeps Spanish when VICIdial sends its default English phrases', () => {
  const t = createTranslator('es', { langRegistered: 'Registered', langRinging: 'Repicando' });
  expect(t('registered')).toBe('Listo');
  expect(t('ringing')).toBe('Repicando');
});

it('reports packet loss of the last interval, not of the whole call', () => {
  const reader = new StatsReader();
  const inbound = (packetsReceived: number, packetsLost: number) =>
    new Map([['in', { type: 'inbound-rtp', kind: 'audio', packetsReceived, packetsLost, jitter: 0.01 }]]);
  expect(reader.read(inbound(90, 10))).toMatchObject({ loss: 10, level: 'poor' });
  expect(reader.read(inbound(190, 10))).toMatchObject({ loss: 0, level: 'good' });
  expect(rate(250, 5, 0)).toBe('fair');
});
