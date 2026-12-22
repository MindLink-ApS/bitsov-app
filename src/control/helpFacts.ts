import { createSignal } from 'solid-js';
import { language, t, type CopyKey } from '../i18n';
import type { BoxState } from './boxPage';
import { APP_COMMIT, APP_VERSION } from './BuildVersions';
import type { NodeOverview } from './types';

/**
 * What the Help page may say about this app and its box. The box's state is not a copy kept
 * here: the app hands over, once, the very answer its own pages are decided from (`boxPage`),
 * so Help follows every read, a read that throws included. Read only; nothing here asks the box.
 */
const [boxSource, setBoxSource] = createSignal<() => BoxState>(() => 'ukendt');
const [overview, setOverview] = createSignal<NodeOverview | null>(null);
/** The app's own page answer; `null` when the app goes away. */
export const followHelpBox = (read: (() => BoxState) | null) => setBoxSource(() => read ?? (() => 'ukendt' as const));
export const helpBox = (): BoxState => boxSource()();
export const noteHelpOverview = (next: NodeOverview | null) => setOverview(next);

/** A drop built with `scripts/package-mac.sh --release` names its version; every other build is a development one. */
export const APP_RELEASED: boolean = typeof __APP_RELEASED__ === 'boolean' && __APP_RELEASED__;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
export const shownVersion = (released = APP_RELEASED, version = APP_VERSION) =>
  released && VERSION.test(version) ? version : t('helpVersionDev');

const STATE_WORDS: Record<BoxState, CopyKey> = {
  koerer: 'helpBoxRunning', starter: 'helpBoxStarting', traege: 'helpBoxSlow', stoppet: 'helpBoxStopped',
  svarer_ikke: 'helpBoxNoAnswer', laast: 'helpBoxLocked', skal_saettes_op: 'helpBoxSetup', net_afvist: 'helpBoxNetwork',
  holdt: 'helpBoxHeld', reparation: 'helpBoxRepair', link_ulaeseligt: 'helpBoxLink', ukendt: 'helpBoxUnknown',
};

/** "BitSov 0.1.4 · 22. dec. · boksen kører": what a photo of the screen should carry. */
export function helpStatusLine(box: BoxState = helpBox(), now = new Date()): string {
  const day = now.toLocaleDateString(language() === 'da' ? 'da-DK' : 'en-GB', { day: 'numeric', month: 'short' });
  return `BitSov ${shownVersion()} · ${day} · ${t(STATE_WORDS[box] ?? 'helpBoxUnknown')}`;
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
  ['box_tilstand', /^(koerer|starter|traege|stoppet|svarer_ikke|laast|skal_saettes_op|net_afvist|holdt|reparation|link_ulaeseligt|ukendt)$/],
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

export type HelpReportInput = { box: BoxState; overview: NodeOverview | null; released?: boolean; version?: string; commit?: string; lang?: string; now?: Date };

/**
 * The text for whoever helps: fixed keys, each value checked against its own shape. No id,
 * address, name, amount, invoice, path or message text can pass any of them.
 */
export function helpReport(input: HelpReportInput): string {
  const o = input.overview;
  // A count is only true while the box runs: an older overview never speaks for a box that does not answer.
  const peers = input.box === 'koerer' && o && Number.isInteger(o.connected_peers) && o.connected_peers >= 0 && o.connected_peers <= 999 ? String(o.connected_peers) : UNKNOWN;
  const values: Record<string, string> = {
    app_version: (input.released ?? APP_RELEASED) && VERSION.test(input.version ?? APP_VERSION) ? (input.version ?? APP_VERSION) : 'udvikling',
    app_build: input.commit ?? APP_COMMIT,
    app_sprog: input.lang ?? language(),
    box_version: o?.version ?? UNKNOWN,
    box_net: o?.network && NETS.includes(o.network) ? o.network : UNKNOWN,
    box_tilstand: input.box,
    kontakter_forbundet: peers,
    tid: (input.now ?? new Date()).toISOString(),
  };
  const lines = HELP_REPORT_SHAPES.map(([key, shape]) => {
    const value = values[key] ?? UNKNOWN;
    return `${key}: ${shape.test(value) ? value : UNKNOWN}`;
  });
  return ['BitSov hjaelp-oplysninger', ...lines].join('\n');
}

export const currentHelpReport = () => helpReport({ box: helpBox(), overview: overview() });
