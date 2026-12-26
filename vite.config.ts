import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';

// Vite dev injects CSS as inline style tags. Relax style-src only while the
// dev server is serving assistant.html. `vite build` leaves the strict policy
// in the file.
function assistantDevCsp(): Plugin {
  return {
    name: 'assistant-dev-csp',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const file = ctx.filename ?? '';
        if (!file.endsWith('assistant.html')) return html;
        if (!ctx.server) return html;
        return html.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");
      },
    },
  };
}

// UI-E2E (scripts/ui-e2e-two-node.sh) only: inject tests/e2e/driver.js into
// the main page and relay one command at a time between it and the runner.
// Dev server only (`apply: 'serve'`) and only with BITSOV_UI_E2E=1, so neither
// `vite build` nor a normal `tauri dev` ever carries it.
export function uiE2eEnabled(command: string, env: Record<string, string | undefined>): boolean {
  return command === 'serve' && env.BITSOV_UI_E2E === '1';
}

function uiE2eDriver(): Plugin {
  type Waiter = (body: string) => void;
  const queue: { id: number; body: string }[] = [];
  const pollers: Waiter[] = [];
  const results = new Map<number, Waiter>();
  let next = 1;
  const read = (req: NodeJS.ReadableStream) =>
    new Promise<string>((ok) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => ok(data));
    });
  return {
    name: 'ui-e2e-driver',
    apply: (_config, { command }) => uiE2eEnabled(command, process.env),
    transformIndexHtml(html, ctx) {
      if (!(ctx.filename ?? '').endsWith('index.html')) return html;
      return html.replace('</body>', '    <script type="module" src="/tests/e2e/driver.js"></script>\n  </body>');
    },
    configureServer(server) {
      server.middlewares.use('/__e2e', async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const reply = (status: number, body = '') => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(body);
        };
        if (req.method !== 'POST') return reply(405);
        if (url.pathname === '/cmd') {
          // Driver long-poll: hand over the next command, or 204 after 20 s.
          const item = queue.shift();
          if (item) return reply(200, item.body);
          const waiter: Waiter = (body) => reply(200, body);
          pollers.push(waiter);
          setTimeout(() => {
            const i = pollers.indexOf(waiter);
            if (i >= 0) { pollers.splice(i, 1); reply(204); }
          }, 20000);
          return;
        }
        if (url.pathname === '/result') {
          const body = await read(req);
          const id = JSON.parse(body).id as number;
          results.get(id)?.(body);
          results.delete(id);
          return reply(204);
        }
        if (url.pathname === '/run') {
          // Runner: one command in, the driver's result out (or 504).
          const cmd = JSON.parse(await read(req));
          const id = next++;
          const body = JSON.stringify({ ...cmd, id });
          const timeout = setTimeout(() => {
            results.delete(id);
            reply(504, JSON.stringify({ ok: false, error: 'driver did not answer' }));
          }, (cmd.args?.timeoutMs ?? 15000) + 10000);
          results.set(id, (out) => { clearTimeout(timeout); reply(200, out); });
          const poller = pollers.shift();
          if (poller) poller(body); else queue.push({ id, body });
          return;
        }
        reply(404);
      });
    },
  };
}

// The six onboarding flags that bring the first paid message to five decisions
// (N4). They are on only in a build for a test network: the parent build
// process names it with BITSOV_BUILD_NETWORK=signet or regtest. Every other
// build, mainnet included, has all six off, and asking for one of them there
// stops the build instead of quietly building something else. In a
// test-network build a single flag can still be turned off with the exact
// value "0". src-tauri/src/build_network.rs applies the same rule to the host.
// The parent build process is shared with Cargo. Deliberately do not load these
// flags from Vite-only .env files, which the Rust host would not see.
export const N4_FLAGS = [
  'VITE_TRUST_IN_SETUP',
  'VITE_TOUCH_SEND_FIRST',
  'VITE_STARTER_BALANCE',
  'VITE_STARTER_AUTO',
  'VITE_KNOCK_IN_SEND',
  'VITE_PASTE_ON_WELCOME',
] as const;
export type N4Flag = (typeof N4_FLAGS)[number];

export function testNetworkBuild(env: Record<string, string | undefined>): boolean {
  return env.BITSOV_BUILD_NETWORK === 'signet' || env.BITSOV_BUILD_NETWORK === 'regtest';
}

export function n4Flag(env: Record<string, string | undefined>, name: N4Flag): '1' | '0' {
  if (testNetworkBuild(env)) return env[name] === '0' ? '0' : '1';
  if (env[name] === '1') {
    throw new Error(`${name}=1 needs BITSOV_BUILD_NETWORK=signet or regtest. A build for any other network keeps the onboarding flags off.`);
  }
  return '0';
}

export function starterBalanceFlag(env: Record<string, string | undefined>): '1' | '0' {
  return n4Flag(env, 'VITE_STARTER_BALANCE');
}

// Automatic starter balance request: one of the six onboarding flags above.
export function starterAutoFlag(env: Record<string, string | undefined>): '1' | '0' {
  return n4Flag(env, 'VITE_STARTER_AUTO');
}

// M6 call media path (src/control/callFlags.ts): node-routed audio is the
// build default; only the exact value "webrtc" selects the pre-M6 lab path
// (scripts/calls/media-check.py). Same parent-process rule as the flag above.
export function callMediaFlag(env: Record<string, string | undefined>): 'node' | 'webrtc' {
  return env.VITE_CALL_MEDIA === 'webrtc' ? 'webrtc' : 'node';
}

// Node-routed call video stays off unless the exact value "node" is set.
// Same parent-process rule as the flags above.
export function callVideoFlag(env: Record<string, string | undefined>): 'node' | 'off' {
  return env.VITE_CALL_VIDEO === 'node' ? 'node' : 'off';
}

// Call sealing stays off unless the exact value "sealed" is set. Same
// parent-process rule as the flags above; src-tauri/build.rs reads it too.
export function callSealFlag(env: Record<string, string | undefined>): 'sealed' | 'off' {
  return env.VITE_CALL_SEAL === 'sealed' ? 'sealed' : 'off';
}

// Beta spend limits (src/control/betaSpendLimits.ts): off unless the exact
// value "1" is set. Same parent-process rule as the flags above; the host's
// option_env!("VITE_BETA_SPEND_LIMITS") reads the same variable.
export function betaSpendLimitsFlag(env: Record<string, string | undefined>): '1' | '0' {
  return env.VITE_BETA_SPEND_LIMITS === '1' ? '1' : '0';
}

// The sidebar's "Advanced" fold (helpers, "Ask your box", public pages) is
// built in unless VITE_RAIL_ADVANCED is "0" or "off"; beta builds set it off.
// Same parent-process rule as the flags above.
export function railAdvancedFlag(env: Record<string, string | undefined>): 'on' | 'off' {
  return env.VITE_RAIL_ADVANCED === '0' || env.VITE_RAIL_ADVANCED === 'off' ? 'off' : 'on';
}

// Owner option (src/onboarding/trustInSetup.ts): Gate G6 shown inside setup.
// One of the six onboarding flags above.
export function trustInSetupFlag(env: Record<string, string | undefined>): '1' | '0' {
  return n4Flag(env, 'VITE_TRUST_IN_SETUP');
}

// First-message Touch ID send. One of the six onboarding flags above.
export function touchSendFirstFlag(env: Record<string, string | undefined>): '1' | '0' {
  return n4Flag(env, 'VITE_TOUCH_SEND_FIRST');
}

// Knock folded into the first "Approve & send". One of the six onboarding
// flags above.
export function knockInSendFlag(env: Record<string, string | undefined>): '1' | '0' {
  return n4Flag(env, 'VITE_KNOCK_IN_SEND');
}

// The contact card pasted on the start screen (no "Paste a contact's card"
// step). One of the six onboarding flags above.
export function pasteOnWelcomeFlag(env: Record<string, string | undefined>): '1' | '0' {
  return n4Flag(env, 'VITE_PASTE_ON_WELCOME');
}

const root = dirname(fileURLToPath(import.meta.url));

// The app's build identity, shown and copied in the Node panel (M6 P2: freeze
// the exact app and node pair). CI's GITHUB_SHA wins; else the local checkout's
// HEAD, with "-dirty" when it has uncommitted changes (never on CI); else
// "unknown". Display only: nothing reads it to decide anything.
const COMMIT = /^[0-9a-f]{7,40}$/i;
export type Git = (args: string[]) => string;
const runGit: Git = (args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
export function appCommit(env: Record<string, string | undefined>, git: Git = runGit): string {
  const ci = env.GITHUB_SHA?.trim() ?? '';
  if (COMMIT.test(ci)) return ci.slice(0, 12).toLowerCase();
  let commit: string;
  try { commit = git(['rev-parse', '--short=12', 'HEAD']).trim().toLowerCase(); } catch { return 'unknown'; }
  if (!COMMIT.test(commit)) return 'unknown';
  if (env.CI) return commit;
  try { if (git(['status', '--porcelain']).trim() !== '') commit += '-dirty'; } catch { /* the commit alone */ }
  return commit;
}
// A release names its app version (BITSOV_APP_VERSION, scripts/package-mac.sh
// --release), bumped per beta drop; otherwise package.json's.
export function appVersion(env: Record<string, string | undefined> = {}): string {
  const named = env.BITSOV_APP_VERSION?.trim() ?? '';
  if (/^\d+\.\d+\.\d+$/.test(named)) return named;
  try { return String(JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version ?? 'unknown'); } catch { return 'unknown'; }
}
// The box version this checkout bundles: the pin in scripts/fetch-node-sidecar.sh, which fetches,
// verifies and places that build (a release checks the bundled box is it). Nothing else is read.
export function bundledBoxTag(script: string = readFileSync(resolve(root, 'scripts/fetch-node-sidecar.sh'), 'utf8')): string {
  const tag = /^TAG="(v\d{1,4}\.\d{1,4}\.\d{1,6}(-[a-z0-9.]{1,16})?)"$/m.exec(script)?.[1];
  return tag ?? 'unknown';
}
// Only a release (scripts/package-mac.sh --release) shows its version; every other build says it is a development one.
export function appReleased(env: Record<string, string | undefined> = {}): boolean {
  return env.BITSOV_RELEASE === '1' && /^\d+\.\d+\.\d+$/.test(env.BITSOV_APP_VERSION?.trim() ?? '');
}

// Tauri CLI hooks always set TAURI_ENV_PLATFORM, and set TAURI_ENV_DEBUG=true
// only for a debug build; a release `tauri build` leaves it unset (never
// "false"). Under Tauri, include the assistant page only when debug, so a
// release bundle does not embed it (scripts/check-mac-bundle.sh verifies). A
// plain `npm run build` (the CI compile gate) runs outside Tauri and still
// builds the page.
export function assistantIncluded(env: Record<string, string | undefined>): boolean {
  if (env.TAURI_ENV_PLATFORM === undefined) return true;
  return env.TAURI_ENV_DEBUG === 'true';
}

const input: Record<string, string> = {
  main: resolve(root, 'index.html'),
};
if (assistantIncluded(process.env)) {
  input.assistant = resolve(root, 'assistant.html');
}

// The dev server port. 1420 matches tauri.conf.json devUrl. The real-window
// harness moves it with BITSOV_VITE_PORT (and a matching devUrl in its own
// --config) so a test run never collides with another dev server. Anything but
// a plain port number 1024-65535 keeps 1420.
export function devPort(env: Record<string, string | undefined>): number {
  const raw = env.BITSOV_VITE_PORT?.trim() ?? '';
  if (!/^[1-9][0-9]{3,4}$/.test(raw)) return 1420;
  const port = Number(raw);
  return port >= 1024 && port <= 65535 ? port : 1420;
}

// The beta funding cap per box, in sats: a whole positive number, or "" (off,
// the default). A mainnet beta build must set it (mainnetBetaFlag). At most
// fifteen digits: a longer number is one the page cannot read exactly, and the
// host reads the same setting by the same rule (src-tauri/src/funding_cap.rs).
export function betaFundingCapFlag(env: Record<string, string | undefined>): string {
  const value = (env.VITE_BETA_FUNDING_CAP_SATS ?? '').trim();
  return /^[1-9]\d{0,14}$/.test(value) ? value : '';
}

// The mainnet beta (real bitcoin): "1" only when the build process names
// BITSOV_BUILD_NETWORK=mainnet, exactly. src-tauri/src/build_network.rs holds
// the host half to the same flag, its own feature and the package's identifier.
// Such a build stops when it carries the test-money limits or names no ceiling
// for what may be put into a box.
export function mainnetBetaFlag(env: Record<string, string | undefined>): '1' | '0' {
  if (env.BITSOV_BUILD_NETWORK === 'bitcoin') {
    throw new Error('BITSOV_BUILD_NETWORK=bitcoin is not a build. The mainnet beta names it BITSOV_BUILD_NETWORK=mainnet.');
  }
  if (env.BITSOV_BUILD_NETWORK !== 'mainnet') return '0';
  if (betaSpendLimitsFlag(env) === '1') {
    throw new Error('VITE_BETA_SPEND_LIMITS=1 is for test money. The mainnet beta has its own limits (src-tauri/src/mainnet_limits.rs).');
  }
  if (betaFundingCapFlag(env) === '') {
    throw new Error('A mainnet beta build needs VITE_BETA_FUNDING_CAP_SATS: the most a box may hold, in whole sats.');
  }
  return '1';
}

// The flags a release build was made with, from the same functions as `define`,
// so scripts/package-mac.sh --release can check the finished app against its
// inputs. Public values only: no hub address, key or path.
export function releaseBuildFlags(env: Record<string, string | undefined>) {
  return {
    app_version: appVersion(env),
    network: env.BITSOV_BUILD_NETWORK ?? '',
    starter_balance: starterBalanceFlag(env),
    starter_auto: starterAutoFlag(env),
    spend_limits: env.VITE_BETA_SPEND_LIMITS === '1' ? '1' : '0',
    funding_cap_sats: betaFundingCapFlag(env),
    call_video: callVideoFlag(env),
    call_seal: callSealFlag(env),
    rail_advanced: railAdvancedFlag(env),
  };
}

// Release builds only (BITSOV_RELEASE=1): write those flags as build-flags.json.
export function releaseFlagsPlugin(env: Record<string, string | undefined>): Plugin {
  return {
    name: 'release-build-flags',
    apply: 'build',
    generateBundle() {
      if (env.BITSOV_RELEASE !== '1') return;
      this.emitFile({ type: 'asset', fileName: 'build-flags.json', source: `${JSON.stringify(releaseBuildFlags(env), null, 2)}\n` });
    },
  };
}

// Tauri desktop dev server. strictPort: a taken port fails instead of moving,
// so devUrl always matches.
// The assistant entry is not the window Tauri shows at startup.
export default defineConfig({
  define: {
    'import.meta.env.VITE_STARTER_BALANCE': JSON.stringify(starterBalanceFlag(process.env)),
    'import.meta.env.VITE_STARTER_AUTO': JSON.stringify(starterAutoFlag(process.env)),
    'import.meta.env.VITE_CALL_MEDIA': JSON.stringify(callMediaFlag(process.env)),
    'import.meta.env.VITE_CALL_VIDEO': JSON.stringify(callVideoFlag(process.env)),
    'import.meta.env.VITE_CALL_SEAL': JSON.stringify(callSealFlag(process.env)),
    'import.meta.env.VITE_RAIL_ADVANCED': JSON.stringify(railAdvancedFlag(process.env)),
    'import.meta.env.VITE_BETA_SPEND_LIMITS': JSON.stringify(betaSpendLimitsFlag(process.env)),
    'import.meta.env.VITE_TRUST_IN_SETUP': JSON.stringify(trustInSetupFlag(process.env)),
    'import.meta.env.VITE_TOUCH_SEND_FIRST': JSON.stringify(touchSendFirstFlag(process.env)),
    'import.meta.env.VITE_KNOCK_IN_SEND': JSON.stringify(knockInSendFlag(process.env)),
    'import.meta.env.VITE_PASTE_ON_WELCOME': JSON.stringify(pasteOnWelcomeFlag(process.env)),
    'import.meta.env.VITE_BETA_FUNDING_CAP_SATS': JSON.stringify(betaFundingCapFlag(process.env)),
    'import.meta.env.VITE_MAINNET_BETA': JSON.stringify(mainnetBetaFlag(process.env)),
    __APP_COMMIT__: JSON.stringify(appCommit(process.env)),
    __APP_VERSION__: JSON.stringify(appVersion(process.env)),
    __APP_RELEASED__: JSON.stringify(appReleased(process.env)),
    __BOX_BUNDLED__: JSON.stringify(bundledBoxTag()),
  },
  plugins: [solid(), assistantDevCsp(), uiE2eDriver(), releaseFlagsPlugin(process.env)],
  clearScreen: false,
  server: { port: devPort(process.env), strictPort: true },
  build: {
    rollupOptions: { input },
  },
});
