import { createSignal } from 'solid-js';
import { language, t, type CopyKey } from '../i18n';
import type { BoxState } from './boxPage';
import { APP_COMMIT, APP_VERSION } from './BuildVersions';
import type { NodeOverview } from './types';
import { STARTER_FINAL_REASONS, STARTER_WAIT_WORDS, starterFinalReason, starterWait, type StarterWait } from './starterWait';

/**
 * What the Help page may say about this app and its box. The box's state is not a copy kept
 * here: the app hands over, once, the very answer its own pages are decided from (`boxPage`),
 * so Help follows every read, a read that throws included. Read only; nothing here asks the box.
 */
const [boxSource, setBoxSource] = createSignal<() => BoxState>(() => 'ukendt');
// True only on the host's positive fact that the box connected now is the one this app started.
const [ownSource, setOwnSource] = createSignal<() => boolean>(() => false);
// The id of the box the app is connected to now, as the host's status says it.
const [nodeSource, setNodeSource] = createSignal<() => string | null>(() => null);
const [overview, setOverview] = createSignal<NodeOverview | null>(null);
/** The app's own page answer, its own-box fact and the connected box's id; `null` when the app goes away. */
export const followHelpBox = (read: (() => BoxState) | null, ownBox: (() => boolean) | null = null, nodeId: (() => string | null) | null = null) => {
  setBoxSource(() => read ?? (() => 'ukendt' as const));
  setOwnSource(() => ownBox ?? (() => false));
  setNodeSource(() => nodeId ?? (() => null));
};
export const helpBox = (): BoxState => boxSource()();
/** Whether the connected box is, by the host's word, the one this app started itself. */
export const helpOwnBox = (): boolean => ownSource()();

/** The box version this build bundles: the pin scripts/fetch-node-sidecar.sh fetches and verifies. */
export const BOX_BUNDLED: string = typeof __BOX_BUNDLED__ === 'string' ? __BOX_BUNDLED__ : 'unknown';
const sameBox = (o: NodeOverview, id: string | null) => !!id && typeof o.node_id === 'string' && o.node_id.toLowerCase() === id.toLowerCase();
/** Keeps an overview only from the box connected now: a late answer from a box that was replaced never overwrites. */
export const noteHelpOverview = (next: NodeOverview | null) => {
  const id = nodeSource()();
  if (next && id && !sameBox(next, id)) return;
  setOverview(next);
};
/**
 * The overview, only while it is the connected box's own: its node id is the one the host's status
 * names now. After box A is replaced by box B, A's overview (and any answer from A that lands late)
 * names A, so it is dropped until B's own overview has landed: no network or count of A's is told as B's.
 */
export const helpOverview = (): NodeOverview | null => {
  const o = overview();
  return o && sameBox(o, nodeSource()()) ? o : null;
};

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
  ['app_build', /^([0-9a-f]{12}(-dirty)?|ukendt)$/],
  ['app_sprog', /^(da|en|ukendt)$/],
  ['box_version', /^(v?\d{1,4}\.\d{1,4}\.\d{1,6}(-[a-z0-9.]{1,16})?( medfoelgende)?|ukendt)$/],
  ['box_net', /^(signet|testnet|mainnet|regtest|ukendt)$/],
  ['box_tilstand', /^(koerer|starter|traege|stoppet|svarer_ikke|laast|skal_saettes_op|net_afvist|holdt|reparation|link_ulaeseligt|ukendt)$/],
  ['kontakter_forbundet', /^(\d{1,3}|ukendt)$/],
  // The automatic starter request's fixed word (starterWait.ts), and whether half an hour has passed.
  ['startpenge', new RegExp(`^((${STARTER_WAIT_WORDS.filter((w) => w !== 'afvist').join('|')})( efter_30_min)?|afvist (${STARTER_FINAL_REASONS.join('|')}|ukendt)|ukendt)$`)],
  ['tid', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/],
];

export type HelpReportInput = {
  box: BoxState; overview: NodeOverview | null;
  /** The host said the connected box is the one this app started itself; absent is not known. */
  ownBox?: boolean;
  /** The box version this build bundles (`BOX_BUNDLED`). */
  bundled?: string;
  released?: boolean; version?: string; commit?: string; lang?: string; now?: Date;
  /** The automatic starter request's own state (`starterWait`); absent or null is unknown. */
  starter?: StarterWait | null;
};

/**
 * The box's version, from a true source only. First the running box's own answer: its release
 * from owner `/status` (`node_version`, never `version`, which is the API label "api v2"). Else a
 * release build's own box on this computer is the build it bundles: said as that, "medfoelgende",
 * and only when the host said that box is the one connected (`ownBox`). Anything else is unknown.
 */
function boxVersion(input: HelpReportInput): string {
  const own = input.overview?.node_version;
  if (typeof own === 'string' && RELEASE.test(own)) return own;
  const released = input.released ?? APP_RELEASED;
  return released && input.ownBox === true ? `${input.bundled ?? BOX_BUNDLED} medfoelgende` : UNKNOWN;
}
const RELEASE = /^\d{1,4}\.\d{1,4}\.\d{1,6}(-[a-z0-9.]{1,16})?$/;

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
    box_version: boxVersion(input),
    box_net: o?.network && NETS.includes(o.network) ? o.network : UNKNOWN,
    box_tilstand: input.box,
    kontakter_forbundet: peers,
    // Refused for good: the reason, one of the node's fixed codes, so the owner can act on it.
    startpenge: !input.starter ? UNKNOWN : input.starter.word === 'afvist'
      ? `afvist ${starterFinalReason(input.starter.reason) ?? UNKNOWN}`
      : `${input.starter.word}${input.starter.late ? ' efter_30_min' : ''}`,
    tid: (input.now ?? new Date()).toISOString(),
  };
  const lines = HELP_REPORT_SHAPES.map(([key, shape]) => {
    const value = values[key] ?? UNKNOWN;
    return `${key}: ${shape.test(value) ? value : UNKNOWN}`;
  });
  return ['BitSov hjaelp-oplysninger', ...lines].join('\n');
}

export const currentHelpReport = () => helpReport({ box: helpBox(), overview: helpOverview(), ownBox: helpOwnBox(), starter: starterWait() });
