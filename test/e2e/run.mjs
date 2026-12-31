/**
 * Real calls: the built phone inside the iframe vicidial.php writes, in Chrome,
 * against a local Asterisk. Usage: node test/e2e/run.mjs [chan_sip|pjsip]
 */
import assert from 'node:assert/strict';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { Asterisk, PASSWORD } from './asterisk.mjs';

const dist = fileURLToPath(new URL('../../dist', import.meta.url));
const shots = fileURLToPath(new URL('../../docs/screenshots', import.meta.url));
mkdirSync(shots, { recursive: true });

const b64 = (text) => Buffer.from(text).toString('base64');
let wssPort = 0;
let takeShots = true;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };

const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/agent') {
    const width = url.searchParams.get('w');
    const height = url.searchParams.get('h');
    const src = url.searchParams.get('src');
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><body style="margin:0"><iframe src="${src.replaceAll('&', '&amp;')}" style="width:${width}px;height:${height}px;background-color:transparent;z-index:17;" scrolling="auto" frameborder="0" allowtransparency="true" id="webphone" name="webphone" allow="microphone *; speakers *;"></iframe>`);
    return;
  }
  const file = join(dist, normalize(url.pathname));
  if (!file.startsWith(dist) || !existsSync(file)) return void response.writeHead(404).end();
  response.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
  createReadStream(file).pipe(response);
}).listen(0);
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--use-fake-device-for-media-stream', '--ignore-certificate-errors', '--no-sandbox'],
});

function phoneUrl({ options = '', password = PASSWORD, settings = '', host = 'localhost' } = {}) {
  const all = `INITIAL_LOAD--DIALPAD_Y--DIALBOX_Y--MUTE_Y--VOLUME_Y${options}--WEBSOCKETURLwss://localhost:${wssPort}/ws--SESSION8600051`
    + (settings ? `--SETTINGS${settings}` : '');
  return `http://${host}:${port}/index.html?phone_login=${b64('gs102')}&phone_login=${b64('gs102')}&phone_pass=${b64(password)}`
    + `&server_ip=${b64('127.0.0.1')}&callerid=&protocol=${b64('SIP')}&codecs=&options=${b64(all)}&system_key=`;
}

async function open(settings = {}, { w = 460, h = 500, microphone = true, before } = {}) {
  const context = await browser.newContext({ permissions: microphone ? ['microphone'] : [], viewport: { width: w, height: h } });
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  page.on('pageerror', (error) => { throw error; });
  await page.goto(`http://localhost:${port}/agent?w=${w}&h=${h}&src=${encodeURIComponent(phoneUrl(settings))}`);
  const frame = page.frameLocator('#webphone');
  const root = frame.locator('#phone');
  return {
    page, frame, root, close: () => context.close(),
    link: (state, timeout = 10_000) => root.and(frame.locator(`[data-link="${state}"]`)).waitFor({ timeout }),
    call: (state, timeout = 10_000) => root.and(frame.locator(`[data-call="${state}"]`)).waitFor({ timeout }),
    notice: (text) => frame.locator('#notice', { hasText: text }).waitFor({ timeout: 15_000 }),
    shot: (name) => (takeShots ? page.screenshot({ path: `${shots}/${name}.png` }) : null),
    /** Loudest sample heard from the server over a second and a half. */
    heard: () => frame.locator('#remote').evaluate(async (audio) => {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(audio.srcObject).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let peak = 0;
      for (let i = 0; i < 60; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        analyser.getFloatTimeDomainData(samples);
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      }
      await context.close();
      return peak;
    }),
  };
}

async function until(check, what, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out: ${what}`);
}

const inConference = (asterisk) => asterisk.cli('confbridge list 8600051').includes('gs102');

const tests = {
  async 'joins the session by itself when dialRegExten is on, then leaves with two clicks'(asterisk) {
    const phone = await open({ options: '--AUTOANSWER_Y', settings: 'dialRegExten:1\\n' });
    await phone.call('active');
    await until(() => inConference(asterisk), 'agent in the conference');
    await phone.frame.locator('#quality[data-level="good"]').waitFor();
    await phone.shot('session');
    await phone.frame.locator('#hangup').click();
    assert.ok(inConference(asterisk), 'the first click must not hang up');
    await phone.frame.locator('#hangup').click();
    await phone.call('none');
    await until(() => !inConference(asterisk), 'agent out of the conference');
    await phone.frame.locator('#join').click();
    await phone.call('active');
    await phone.close();
    await until(() => !inConference(asterisk), 'hang up when the page closes');
  },
  async 'auto answers the call VICIdial places to the agent'(asterisk) {
    const phone = await open({ options: '--AUTOANSWER_Y' });
    await phone.link('registered');
    assert.equal(await phone.root.getAttribute('data-call'), 'none');
    asterisk.callAgent('"ACagcW17356139506666" <0000000000>');
    await phone.call('active');
    assert.equal(await phone.frame.locator('#peer').textContent(), 'Agent session');
    await until(() => inConference(asterisk), 'agent in the conference');
    await phone.close();
  },
  async 'rings when auto answer is off and can decline or answer'(asterisk) {
    const phone = await open();
    await phone.link('registered');
    asterisk.callAgent('"Ana Perez" <8095551234>');
    await phone.call('incoming');
    assert.equal(await phone.frame.locator('#peer').textContent(), 'Ana Perez (8095551234)');
    await phone.shot('incoming');
    await phone.frame.locator('#hangup').click();
    await phone.call('none');
    asterisk.callAgent('"Ana Perez" <8095551234>');
    await phone.call('incoming');
    await phone.frame.locator('#answer').click();
    await phone.call('active');
    await phone.close();
  },
  async 'carries audio both ways, and none when muted'() {
    const phone = await open();
    await phone.link('registered');
    await phone.shot('idle');
    await phone.frame.locator('#number').fill('700');
    await phone.frame.locator('#call').click();
    await phone.call('active');
    await phone.page.waitForTimeout(1500);
    const loud = await phone.heard();
    assert.ok(loud > 0.05, `the echo should come back, heard ${loud}`);
    await phone.frame.locator('#mute').click();
    await phone.page.waitForTimeout(1500);
    const quiet = await phone.heard();
    assert.ok(quiet < 0.01, `muted audio should not leave, heard ${quiet}`);
    await phone.frame.locator('#mute').click();
    await phone.page.waitForTimeout(1500);
    assert.ok((await phone.heard()) > 0.05, 'unmuting should bring the audio back');
    await phone.frame.locator('#settings-toggle').click();
    await phone.page.waitForTimeout(300);
    await phone.shot('settings');
    const mics = await phone.frame.locator('#mic option').evaluateAll((options) => options.map((option) => option.value));
    assert.ok(mics.length > 1, 'microphones should be listed');
    await phone.frame.locator('#mic').selectOption(mics.at(-1));
    await phone.page.waitForTimeout(1500);
    assert.ok((await phone.heard()) > 0.05, 'audio should follow the new microphone');
    await phone.close();
  },
  async 'sends digits from the keypad and the number box'(asterisk) {
    const before = asterisk.log.length;
    const phone = await open();
    await phone.link('registered');
    await phone.frame.locator('#number').fill('701');
    await phone.frame.locator('#number').press('Enter');
    await phone.call('active');
    await phone.page.waitForTimeout(1000);
    for (const digit of ['1', '*', '9']) await phone.frame.locator('#keypad button', { hasText: digit }).click({ delay: 50 });
    await phone.frame.locator('#number').pressSequentially('250', { delay: 100 });
    const received = () => [...asterisk.log.slice(before).matchAll(/DTMF end '(.)' received/g)].map((match) => match[1]).join('');
    await until(() => received() === '1*9250', 'digits at the server').catch((error) => { throw new Error(`${error.message}, got ${received()}`); });
    assert.equal(await phone.frame.locator('#number').inputValue(), '');
    await phone.close();
  },
  async 'explains busy and unknown numbers, and cancels a ringing call'(asterisk) {
    const phone = await open();
    await phone.link('registered');
    const dial = async (number) => {
      await phone.frame.locator('#number').fill(number);
      await phone.frame.locator('#call').click();
    };
    await dial('702');
    await phone.notice('Busy');
    await dial('5550000');
    await phone.notice('does not exist');
    await dial('703');
    await phone.call('ringing');
    await phone.frame.locator('#hangup').click();
    await phone.call('none');
    await until(() => asterisk.cli('core show channels count').includes('0 active channels'), 'no channel left');
    await phone.close();
  },
  async 'explains a wrong password, a blocked microphone and a missing web socket'() {
    const wrong = await open({ password: 'nope' });
    await wrong.link('failed');
    await wrong.notice('refused this phone');
    await wrong.shot('error');
    await wrong.close();
    const blocked = await open({ settings: 'dialRegExten:1\\n' }, { microphone: false });
    await blocked.notice('blocking the microphone');
    await blocked.close();
    const page = await browser.newPage();
    await page.goto(phoneUrl().replace(/options=[^&]*/, `options=${b64('INITIAL_LOAD')}`));
    await page.getByText('Web Socket URL is empty').waitFor();
    await page.close();
  },
  async 'follows vici-wind dark mode and fits its 300 px drawer and the bar'() {
    const dark = () => { localStorage.setItem('agc_theme', 'dark'); };
    const drawer = await open({ options: '--AUTOANSWER_Y', settings: 'dialRegExten:1\\n' }, { w: 280, h: 500, before: dark });
    await drawer.call('active');
    await drawer.page.waitForTimeout(2500);
    assert.ok(await drawer.frame.locator('html.agc-dark').count(), 'dark class');
    const overflow = await drawer.root.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);
    assert.ok(overflow[0] <= 0 && overflow[1] <= 0, `no scrolling at 280x500, got ${overflow}`);
    await drawer.shot('drawer-dark');
    await drawer.close();
    const bar = await open({ options: '--AUTOANSWER_Y', settings: 'dialRegExten:1\\n' }, { w: 1085, h: 36 });
    await bar.call('active');
    await bar.page.waitForTimeout(2500);
    const barOverflow = await bar.root.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);
    assert.ok(barOverflow[0] <= 0 && barOverflow[1] <= 0, `no scrolling at 1085x36, got ${barOverflow}`);
    await bar.shot('bar');
    await bar.close();
  },
  async 'works from another site than the agent screen'(asterisk) {
    const phone = await open({ host: '127.0.0.1', options: '--AUTOANSWER_Y', settings: 'dialRegExten:1\\n' });
    await phone.call('active');
    await until(() => inConference(asterisk), 'agent in the conference');
    await phone.close();
  },
  async 'comes back to the session after the server restarts'(asterisk) {
    const phone = await open({ options: '--AUTOANSWER_Y', settings: 'dialRegExten:1\\n' });
    await phone.call('active');
    await asterisk.stop();
    await phone.link('offline');
    await asterisk.start();
    await phone.link('registered', 40_000);
    await until(() => inConference(asterisk), 'agent back in the conference', 60_000);
    await phone.call('active');
    await phone.close();
  },
};

let failed = 0;
const drivers = process.argv[2] ? [process.argv[2]] : ['chan_sip', 'pjsip'];
const only = process.argv[3];
for (const driver of drivers) {
  const asterisk = new Asterisk(driver);
  wssPort = asterisk.wssPort;
  takeShots = driver === drivers[0] && driver === 'chan_sip';
  await asterisk.start();
  for (const [name, test] of Object.entries(tests)) {
    if (only && !name.includes(only)) continue;
    try {
      await test(asterisk);
      console.log(`ok    ${driver}: ${name}`);
    } catch (error) {
      failed++;
      console.log(`FAIL  ${driver}: ${name}\n      ${error.stack?.split('\n').slice(0, 6).join('\n      ')}`);
      for (const context of browser.contexts()) await context.close();
    }
  }
  await asterisk.stop();
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
