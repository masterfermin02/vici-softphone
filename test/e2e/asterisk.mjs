/** A throwaway Asterisk that looks like a VICIdial server to the phone. */
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.tmp', import.meta.url));
export const PASSWORD = 'S3cret-pass';

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

export class Asterisk {
  constructor(driver) {
    this.driver = driver;
    // Separate ports, so both drivers can be tested at the same time.
    this.offset = driver === 'chan_sip' ? 0 : 1000;
    this.wssPort = 18089 + this.offset;
    this.dir = `${dir}/${driver}`;
    rmSync(this.dir, { recursive: true, force: true });
    for (const sub of ['etc', 'run', 'log', 'spool/outgoing', 'spool/tmp', 'db']) mkdirSync(`${this.dir}/${sub}`, { recursive: true });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
      '-keyout', `${this.dir}/key.pem`, '-out', `${this.dir}/cert.pem`], { stdio: 'ignore' });
    this.#write();
  }

  #write() {
    const { dir: d, driver, offset, wssPort } = this;
    const tls = `dtlscertfile=${d}/cert.pem\ndtlsprivatekey=${d}/key.pem`;
    const files = {
      'asterisk.conf': `[directories](!)
astetcdir => ${d}/etc
astmoddir => /usr/lib/x86_64-linux-gnu/asterisk/modules
astvarlibdir => /usr/share/asterisk
astdbdir => ${d}/db
astkeydir => ${d}
astdatadir => /usr/share/asterisk
astagidir => /usr/share/asterisk/agi-bin
astspooldir => ${d}/spool
astrundir => ${d}/run
astlogdir => ${d}/log
[options]
verbose = 3
documentation_language = en_US
`.replace('[directories](!)', '[directories]'),
      'modules.conf': `[modules]
autoload=yes
noload => ${driver === 'chan_sip' ? 'chan_pjsip.so' : 'chan_sip.so'}
${driver === 'chan_sip' ? 'noload => res_pjsip_transport_websocket.so\nnoload => res_pjsip.so\nload => chan_sip.so' : ''}
`,
      'logger.conf': '[general]\n[logfiles]\nfull => notice,warning,error,verbose,dtmf\n',
      'http.conf': `[general]\nenabled=yes\nbindaddr=127.0.0.1\nbindport=${18088 + offset}\ntlsenable=yes\ntlsbindaddr=127.0.0.1:${wssPort}\ntlscertfile=${d}/cert.pem\ntlsprivatekey=${d}/key.pem\n`,
      'rtp.conf': `[general]\nrtpstart=${20000 + offset}\nrtpend=${20200 + offset}\nicesupport=yes\n`,
      'confbridge.conf': '[general]\n[default_user]\ntype=user\nquiet=yes\n[default_bridge]\ntype=bridge\n',
      'extensions.conf': `[default]
exten => 8600051,1,Answer()
 same => n,ConfBridge(\${EXTEN})
 same => n,Hangup()
exten => 700,1,Answer()
 same => n,Echo()
exten => 701,1,Answer()
 same => n,Wait(30)
exten => 702,1,Busy(5)
exten => 703,1,Ringing()
 same => n,Wait(30)
`,
      // The template VICIdial documents for web phones.
      'sip.conf': `[general]
context=default
udpbindaddr=127.0.0.1:15060
transport=udp,ws,wss
[gs102]
username=gs102
secret=${PASSWORD}
type=friend
host=dynamic
context=default
encryption=yes
avpf=yes
icesupport=yes
directmedia=no
transport=wss
force_avp=yes
dtlsenable=yes
dtlsverify=no
${tls}
dtlssetup=actpass
rtcp_mux=yes
disallow=all
allow=ulaw
`,
      'pjsip.conf': `[wss]
type=transport
protocol=wss
bind=127.0.0.1
[gs102]
type=aor
max_contacts=1
remove_existing=yes
[gs102]
type=auth
auth_type=userpass
username=gs102
password=${PASSWORD}
[gs102]
type=endpoint
aors=gs102
auth=gs102
context=default
webrtc=yes
${tls.replaceAll('dtlscertfile', 'dtls_cert_file').replaceAll('dtlsprivatekey', 'dtls_private_key')}
disallow=all
allow=opus,ulaw
`,
    };
    for (const [name, content] of Object.entries(files)) writeFileSync(`${d}/etc/${name}`, content);
    for (const name of ['codecs.conf', 'indications.conf', 'features.conf']) {
      if (existsSync(`/etc/asterisk/${name}`)) cpSync(`/etc/asterisk/${name}`, `${d}/etc/${name}`);
    }
  }

  async start() {
    this.process = spawn('asterisk', ['-f', '-C', `${this.dir}/etc/asterisk.conf`], { stdio: 'ignore' });
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      if (this.cli('core waitfullybooted').includes('fully booted')) return;
    }
    throw new Error(`Asterisk did not start, see ${this.dir}/log/full`);
  }

  cli(command) {
    try {
      return execFileSync('asterisk', ['-C', `${this.dir}/etc/asterisk.conf`, '-rx', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  }

  get log() { return read(`${this.dir}/log/full`); }

  /** What VICIdial does to bring an agent into their session. */
  callAgent(callerId) {
    const technology = this.driver === 'chan_sip' ? 'SIP' : 'PJSIP';
    writeFileSync(`${this.dir}/spool/tmp/call`, `Channel: ${technology}/gs102\nCallerID: ${callerId}\nContext: default\nExtension: 8600051\nPriority: 1\nWaitTime: 20\n`);
    renameSync(`${this.dir}/spool/tmp/call`, `${this.dir}/spool/outgoing/call`);
  }

  async stop(signal = 'SIGKILL') {
    if (!this.process || this.process.exitCode !== null || this.process.signalCode) return;
    const exited = new Promise((resolve) => this.process.once('exit', resolve));
    this.process.kill(signal);
    await exited;
  }
}
