# vici-softphone

A browser softphone for the VICIdial agent screen. It takes the same URL VICIdial builds for
ViciPhone, so it replaces it without touching VICIdial's code, in the standard agent screen and in
[vici-wind](https://github.com/masterfermin02/vici-wind).

| In a session | vici-wind drawer, dark | Incoming call |
| --- | --- | --- |
| ![In a session](docs/screenshots/session.png) | ![Dark drawer](docs/screenshots/drawer-dark.png) | ![Incoming call](docs/screenshots/incoming.png) |

As a bar (`$webphone_location = 'bar'`):

![Bar](docs/screenshots/bar.png)

## What it adds to ViciPhone

- Reconnects and registers again by itself, and returns to the session if the audio drops.
- "Join session" button when the agent is out of their session, and a second click to leave it.
- Microphone and speaker selection, remembered in the browser, also in the middle of a call.
- Microphone level, with a warning when the headset sends no sound or the agent talks while muted.
- Call timer and connection quality (latency, jitter, packet loss).
- Error messages that say which VICIdial setting to check.
- English and Spanish.

Not included: hold and transfer (VICIdial's own buttons do that) and video.

## Install

`dist/` is ready to use: static files, no PHP and no Node on the server.

1. Copy it to the web server that serves the agent screen, for example:

   ```
   cp -r dist /srv/www/htdocs/agc/softphone
   ```

2. Try it with one user group first: **Admin > User Groups > Webphone URL Override**

   ```
   https://LOCALFQDN/agc/softphone/index.html
   ```

   VICIdial replaces `LOCALFQDN` with the host of the agent screen. To give it to everyone, put the
   same URL in **Admin > System Settings > Webphone URL**. To go back, restore the old value.

If ViciPhone already works on the server, that is all. If not, web phones also need:

- The agent screen on `https://`, with a certificate browsers trust.
- **Admin > Servers**: Web Socket URL (`wss://dialer.example.com:8089/ws`) and External Server IP.
- **Admin > Phones**: Set As Webphone `Y`, Webphone Auto-Answer `Y`, Use External Server IP `Y`, and a
  template with these lines:

  ```
  type=friend
  host=dynamic
  encryption=yes
  avpf=yes
  icesupport=yes
  directmedia=no
  transport=wss
  force_avp=yes
  dtlsenable=yes
  dtlsverify=no
  dtlscertfile=/path/to/cert.pem
  dtlsprivatekey=/path/to/key.pem
  dtlssetup=actpass
  rtcp_mux=yes
  ```

- Port 8089 (TCP) and the RTP ports of `rtp.conf` (UDP) open to the agents.

### In vici-wind

The dark mode and accent colour are followed without any change, as long as the phone is on the same
host as the agent screen. The side drawer is 300 px wide: set `$webphone_width = 280;` in
`www/agc/options.php` so the phone fits it.

## Settings

The phone obeys the webphone fields of **Admin > Phones** (dialpad, dialbox, mute, volume, auto answer,
debug). The layout field accepts `light`, `dark` or `auto`; CSS files made for ViciPhone are ignored.

These lines go in the settings container of the phone (`VICIPHONE_SETTINGS` by default). ViciPhone
ignores the ones it does not know.

| Line | Values | Default |
| --- | --- | --- |
| `dialRegExten` | `1` to enter the session on login, without the "Call Agent Webphone" step | `0` |
| `autoGain`, `echoCan`, `noiseSup` | `1` or `0`. The container VICIdial ships sets all three to `0` | `1` |
| `progReg` | `na`, `eu`, `uk`: ringing tone of outgoing calls | `na` |
| `language` | `en`, `es` | `en` |
| `theme` | `light`, `dark`, `auto` | `light` |
| `dtmfMode` | `rtp` (RFC 4733) or `info` (SIP INFO) | `rtp` |
| `stunServer` | such as `stun:stun.example.com:3478` | none |

Of the `lang...` phrases, the phone uses the status ones (`langRegistered`, `langRinging`...).

## Development

```
npm install
npm run dev
npm test            # unit tests
npm run test:e2e    # real calls: needs Asterisk 20 and Chrome (set CHROME to its path)
```

The end-to-end tests start their own Asterisk, with `chan_sip` and then with `pjsip`, and make calls from
Chrome inside the same iframe VICIdial writes. `node test/e2e/run.mjs pjsip` runs one of them.

`src/config.ts` reads VICIdial's URL, `src/phone.ts` handles the SIP account and the call, and
`src/main.ts` draws the page. Run `npm run build` before committing: `dist/` is part of the repository.

Third-party code in `dist/`: see [THIRD_PARTY.md](THIRD_PARTY.md).

## License

Copyright © 2026 masterfermin02. AGPLv2 (Affero General Public License, version 2 or any later version), the same
as VICIdial and vici-wind: see [LICENSE](LICENSE). The code and fonts of others bundled in `dist/` keep their own
licenses (MIT and SIL Open Font License 1.1).
