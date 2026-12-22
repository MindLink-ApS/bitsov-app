import { createSignal } from 'solid-js';
import { language, t, type CopyKey } from '../i18n';
import type { NodeStatus } from '../onboarding/pairing';
import { APP_COMMIT, APP_VERSION } from './BuildVersions';
import type { NodeOverview } from './types';

/**
 * What the Help page may say about this app and its box: the status the host already gave
 * the page and, once the box answered, its overview. Read only; nothing here asks the box.
 */
const [status, setStatus] = createSignal<NodeStatus | null>(null);
const [overview, setOverview] = createSignal<NodeOverview | null>(null);
export const noteHelpStatus = (next: NodeStatus | null) => setStatus(next);
export const noteHelpOverview = (next: NodeOverview | null) => setOverview(next);

/** A drop built with `scripts/package-mac.sh --release` names its version; every other build is a development one. */
export const APP_RELEASED: boolean = typeof __APP_RELEASED__ === 'boolean' && __APP_RELEASED__;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
export const shownVersion = (released = APP_RELEASED, version = APP_VERSION) =>
  released && VERSION.test(version) ? version : t('helpVersionDev');

/** One word for the box: running, or the one known reason it is not. Never the box's own text. */
export type BoxState = 'koerer' | 'starter' | 'traege' | 'stoppet' | 'svarer_ikke' | 'laast' | 'skal_saettes_op'
  | 'net_afvist' | 'reparation' | 'link_ulaeseligt' | 'ukendt';
export function boxState(s: NodeStatus | null): BoxState {
  if (!s) return 'ukendt';
  if (s.network_refusal && s.network_refusal !== 'none') return 'net_afvist';
  if (s.initialization_repair && s.initialization_repair !== 'none') return 'reparation';
  if (s.link_unreadable) return 'link_ulaeseligt';
  if (s.locked) return 'laast';
  if (s.local_setup_needed) return 'skal_saettes_op';
  if (s.box_stopped) return 'stoppet';
  if (s.box_slow) return 'traege';
  if (s.ready) return 'koerer';
  return s.error ? 'svarer_ikke' : 'starter';
}
const STATE_WORDS: Record<BoxState, CopyKey> = {
  koerer: 'helpBoxRunning', starter: 'helpBoxStarting', traege: 'helpBoxSlow', stoppet: 'helpBoxStopped',
  svarer_ikke: 'helpBoxNoAnswer', laast: 'helpBoxLocked', skal_saettes_op: 'helpBoxSetup', net_afvist: 'helpBoxNetwork',
  reparation: 'helpBoxRepair', link_ulaeseligt: 'helpBoxLink', ukendt: 'helpBoxUnknown',
};

/** "BitSov 0.1.4 · 22. dec. · boksen kører": what a photo of the screen should carry. */
export function helpStatusLine(s: NodeStatus | null = status(), now = new Date()): string {
  const day = now.toLocaleDateString(language() === 'da' ? 'da-DK' : 'en-GB', { day: 'numeric', month: 'short' });
  return `BitSov ${shownVersion()} · ${day} · ${t(STATE_WORDS[boxState(s)])}`;
}

const UNKNOWN = 'ukendt';
const NETS = ['signet', 'testnet', 'mainnet', 'regtest'];
/** Each line's only allowed shape. Anything else is `ukendt`; nothing else is ever written. */
export const HELP_REPORT_SHAPES: [string, RegExp][] = [
  ['app_version', /^(\d{1,4}\.\d{1,4}\.\d{1,6}|udvikling)$/],
  ['app_build', /^([0-9a-f]{12}|ukendt)$/],
  ['app_sprog', /^(da|en|ukendt)$/],
  ['box_version', /^(v?\d{1,4}\.\d{1,4}\.\d{1,6}(-[a-z0-9.]{1,16})?|ukendt)$/],
  ['box_net', /^(signet|testnet|mainnet|regtest|ukendt)$/],
  ['box_tilstand', /^(koerer|starter|traege|stoppet|svarer_ikke|laast|skal_saettes_op|net_afvist|reparation|link_ulaeseligt|ukendt)$/],
  ['kontakter_forbundet', /^(\d{1,3}|ukendt)$/],
  ['seneste_afvisninger', /^ukendt$/],
  ['macos', /^ukendt$/],
  ['mac_arkitektur', /^ukendt$/],
  ['tailscale', /^ukendt$/],
  ['mikrofon', /^ukendt$/],
  ['notifikationer', /^ukendt$/],
  ['lokalt_netvaerk', /^ukendt$/],
  ['tid', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/],
];

export type HelpReportInput = { status: NodeStatus | null; overview: NodeOverview | null; released?: boolean; version?: string; commit?: string; lang?: string; now?: Date };

/**
 * The text for whoever helps: fixed keys, each value checked against its own shape. No id,
 * address, name, amount, invoice, path or message text can pass any of them.
 */
export function helpReport(input: HelpReportInput): string {
  const o = input.overview;
  const peers = o && Number.isInteger(o.connected_peers) && o.connected_peers >= 0 && o.connected_peers <= 999 ? String(o.connected_peers) : UNKNOWN;
  const values: Record<string, string> = {
    app_version: (input.released ?? APP_RELEASED) && VERSION.test(input.version ?? APP_VERSION) ? (input.version ?? APP_VERSION) : 'udvikling',
    app_build: input.commit ?? APP_COMMIT,
    app_sprog: input.lang ?? language(),
    box_version: o?.version ?? UNKNOWN,
    box_net: o?.network && NETS.includes(o.network) ? o.network : UNKNOWN,
    box_tilstand: boxState(input.status),
    kontakter_forbundet: peers,
    tid: (input.now ?? new Date()).toISOString(),
  };
  const lines = HELP_REPORT_SHAPES.map(([key, shape]) => {
    const value = values[key] ?? UNKNOWN;
    return `${key}: ${shape.test(value) ? value : UNKNOWN}`;
  });
  return ['BitSov hjaelp-oplysninger', ...lines].join('\n');
}

export const currentHelpReport = () => helpReport({ status: status(), overview: overview() });
export const helpStatus = status;
