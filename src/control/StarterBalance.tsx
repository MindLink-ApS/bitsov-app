import { TestMoneyMark } from './testMoney';
import { usePairingActivity } from '../pairingActivity';
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { t, type CopyKey } from '../i18n';
import { amount } from './format';
import { localSetupCompletedFor } from './setupSession';
import { starterNotReady, type StarterApi, type StarterNotReady, type StarterStatus } from './starter';
import { clockJump } from './clockJump';
import { noteStarterWait, starterFinalReason, type StarterFinalReason, STARTER_LATE_MS, STARTER_WAIT_SENTENCE, starterAutoRunsFor, starterReasonWord, starterWait, type StarterChannels, type StarterWaitWord } from './starterWait';

const inFlight = new Set<string>();
const requestKey = (nodeId: string) => `bitsov.starter-request.${nodeId}`;
const autoMarkerKey = (nodeId: string) => `bitsov.starter-auto.${nodeId}`;
const declinedKey = (nodeId: string) => `bitsov.starter-declined.${nodeId}`;
const scheduled = (s: StarterStatus) => s.state === 'refused' && s.retry_allowed === true
  && s.retry_after_unix != null && s.detail !== 'auto_retry_exhausted';
const adopting = (s: StarterStatus) => s.detail?.startsWith('adopt:') === true;
const NOT_READY_WORDS: Record<StarterNotReady, CopyKey> = {
  starter_disabled: 'starterNotReadyOff',
  network_not_allowed: 'starterNotReadyNetwork',
  hub_not_configured: 'starterNotReadySetup',
  trust_no_reserve_required: 'starterNotReadySetup',
  hub_unsupported: 'starterNotReadyHub',
  money_not_ready: 'starterNotReadyMoney',
};
/** A refused request says the hub's reason when it is one we can word; otherwise just "refused". */
const REFUSED_WORDS: Partial<Record<string, CopyKey>> = {
  already_served: 'starterRefusedAlreadyServed',
  network_mismatch: 'starterRefusedNetwork',
  daily_cap_reached: 'starterRefusedDailyCap',
  hub_insufficient_funds: 'starterRefusedNoFunds',
};
const refusedWords = (reason: string | null | undefined) => {
  // Only the table's own entries: a reason like "__proto__" or "constructor" is unknown.
  const key = reason && Object.prototype.hasOwnProperty.call(REFUSED_WORDS, reason) ? REFUSED_WORDS[reason] : undefined;
  const why = key ?? reasonSentence(reason);
  return why ? `${t('starterRefused')}. ${t(why)}` : t('starterRefused');
};
/** The reasons that pass by themselves, in the same words as the waiting line. */
const reasonSentence = (reason: string | null | undefined): CopyKey | undefined => {
  const word = starterReasonWord(reason);
  return word ? STARTER_WAIT_SENTENCE[word] : undefined;
};
const confirmed = (s: StarterStatus) => s.state === 'ready' && s.verified === true;
const terminal = (s: StarterStatus) => confirmed(s) || (s.state === 'refused' && !scheduled(s) && !adopting(s));

export type StarterBalanceProps = {
  enabled?: boolean; auto?: boolean; network?: string | null; capabilities?: string[]; nodeId: string; api: StarterApi;
};
type Navigation = { open?: boolean; onOpen?: () => void; onHidden?: () => void };

/**
 * The network and capabilities of an overview, only if that overview is from
 * `nodeId` (compared lower-cased). An overview read from another node (a stale
 * read after a switch) says nothing about this one: no network, no
 * capabilities, so no starter request.
 */
export function starterReadFor(
  nodeId: string | null | undefined,
  overview: { node_id?: string | null; network?: string | null; capabilities?: string[] | null } | null | undefined,
): { network?: string | null; capabilities?: string[] } {
  const own = nodeId?.trim().toLowerCase();
  const read = overview?.node_id?.trim().toLowerCase();
  if (!own || !read || own !== read) return {};
  return { network: overview!.network, capabilities: overview!.capabilities ?? undefined };
}

const eligibleNodeId = (props: StarterBalanceProps) =>
  (props.enabled ?? (import.meta.env.VITE_STARTER_BALANCE === '1'))
  && props.network === 'signet'
  && props.capabilities?.includes('starter_channel_request_v1')
  && props.nodeId;

type WriteAheadResult =
  | { ok: true; status: StarterStatus }
  | { ok: false; kind: 'storage' | 'request'; notReady?: StarterNotReady };

async function writeAheadRequest(
  key: string,
  api: StarterApi,
  nextId: () => string,
  onSaved?: (id: string) => void,
): Promise<WriteAheadResult> {
  let id: string;
  try {
    id = nextId();
    // Write ahead of dispatch. Storage failure must never send a request.
    localStorage.setItem(key, id);
    onSaved?.(id);
  } catch { return { ok: false, kind: 'storage' }; }
  inFlight.add(key);
  try { return { ok: true, status: await api.request(id) }; }
  catch (e) {
    const notReady = starterNotReady(e);
    // Refused before the node stored anything: this ID started nothing, so forget it.
    if (notReady) { try { localStorage.removeItem(key); } catch { /* the next send reuses it harmlessly */ } }
    return notReady ? { ok: false, kind: 'request', notReady } : { ok: false, kind: 'request' };
  }
  finally { inFlight.delete(key); }
}

/** Reconciles stored request ID with a settled status; returns whether storage failed. */
function reconcileStoredRequest(key: string, next: StarterStatus): boolean {
  try {
    if (terminal(next)) localStorage.removeItem(key);
    else if (next.request_id) localStorage.setItem(key, next.request_id);
    return false;
  } catch { return true; }
}

/** Gate before mounting: an unknown network/capability never triggers discovery. */
export function StarterBalance(props: StarterBalanceProps & Navigation) {
  return <Show when={eligibleNodeId(props)} keyed>{nodeId => <StarterStep nodeId={nodeId} api={props.api}
    auto={props.auto} open={props.open} onOpen={props.onOpen} onHidden={props.onHidden} />}</Show>;
}

/** The automatic first request (behind VITE_STARTER_AUTO); renders nothing visible. */
/**
 * `channels`: what the wallet's channel list says (`starterChannels`). Only money to send ends the
 * asking, and only while it is there: a channel still opening, or not active, is part of the wait.
 */
export function StarterAutoRequest(props: StarterBalanceProps & { setupDone?: boolean; channels?: StarterChannels | null }) {
  const active = () => {
    if (!(props.auto ?? (import.meta.env.VITE_STARTER_AUTO === '1'))) return false;
    const nodeId = eligibleNodeId(props);
    if (!nodeId) return false;
    // A box whose automatic request has begun keeps it after a restart: the setup flag lives in memory only.
    return (props.setupDone ?? localSetupCompletedFor(nodeId)) || autoBegun(nodeId) ? nodeId : false;
  };
  return <Show when={active()} keyed>{nodeId => <StarterAutoStep nodeId={nodeId} api={props.api} channels={() => props.channels ?? null} />}</Show>;
}

const AUTO_POLL_MS = 5000;
/** After the first ten minutes the box is read less often: nothing it says changes that fast. */
const AUTO_SLOW_POLL_MS = 30_000;
const AUTO_FAST_MS = 10 * 60 * 1000;
/** Between two looks 5 s apart, a gap this long is a sleep; a hidden page may be woken only once a minute. */
const SLEPT_MS = 2 * 60 * 1000;
/** Between the app's own asks, when the reason passes by itself: 1, 2, 5, then every 10 minutes. */
export const AUTO_RETRY_MS: readonly number[] = [60_000, 120_000, 300_000, 600_000];
/** The box's request saw no answer from the hub: the same id is asked again, which re-arms its sending. */
const SILENT = new Set(['delivery_retry_exhausted', 'hub_silent_24h']);

/** The first automatic ask's time (ms), or a mark from an older app that sent once. */
const autoBegun = (nodeId: string) => { try { return localStorage.getItem(autoMarkerKey(nodeId)) != null; } catch { return false; } };

/** `word` null: say nothing (no line that money is on its way, or that the app tries again). */
type AutoNext =
  | { act: 'wait'; word: StarterWaitWord | null }
  | { act: 'ask'; word: StarterWaitWord | null; id: 'saved' | 'same' | 'new'; notBefore?: number }
  | { act: 'stop'; word: StarterWaitWord | null };

/**
 * The hub's refusals that pass (the node's own `retryable`, starter_newcomer.rs, and the ones the app
 * words and asks again for). Every other refusal is final: asking again changes nothing.
 */
const PASSING = new Set(['daily_cap_reached', 'hub_busy', 'rate_limited', 'ln_peer_not_connected', 'hub_insufficient_funds',
  'fee_too_high', 'open_failed', 'hub_capacity', 'not_invited']);

/**
 * What the automatic request does on what the box says. The box decides each request: a request it
 * stored is asked again with its own id (it answers the same), and only a refusal that ended the
 * request gets a new id (node starter_newcomer.rs). A refusal the box retries itself is left to it.
 */
export function autoNext(s: StarterStatus): AutoNext {
  if (confirmed(s)) return { act: 'stop', word: 'klar' };
  switch (s.state) {
    // No hub to ask: nothing is on its way, so nothing is said.
    case 'not_requested': return s.hub_configured === true ? { act: 'ask', word: 'venter', id: 'saved' } : { act: 'wait', word: null };
    case 'opening': case 'ready': return { act: 'wait', word: 'aabner' };
    case 'requested':
      if (s.detail && SILENT.has(s.detail)) return { act: 'ask', word: 'intet_svar', id: 'same' };
      return { act: 'wait', word: s.detail === 'hub_unreachable' ? 'intet_svar' : 'venter' };
    case 'refused': {
      // The hub gave this box a grant under another request: that one is on its way.
      if (adopting(s)) return { act: 'wait', word: 'venter' };
      // Served already, on another network, or refused for good: asking again changes nothing. What
      // stays is said where the person waits (`afvist`, with the reason), unless money is there.
      if (!s.reason || !PASSING.has(s.reason)) return { act: 'stop', word: 'afvist' };
      const word = starterReasonWord(s.reason);
      // The node asks again itself at the hub's time: say why, never that money is coming.
      if (scheduled(s)) return { act: 'wait', word };
      const notBefore = typeof s.retry_after_unix === 'number' && Number.isFinite(s.retry_after_unix) ? s.retry_after_unix * 1000 : undefined;
      return { act: 'ask', word, id: 'new', ...(notBefore ? { notBefore } : {}) };
    }
    // A state this app does not know: keep reading, promise nothing.
    default: return { act: 'wait', word: null };
  }
}

function StarterAutoStep(props: { nodeId: string; api: StarterApi; channels: () => StarterChannels | null }) {
  const key = requestKey(props.nodeId);
  const marker = autoMarkerKey(props.nodeId);
  const declined = declinedKey(props.nodeId);
  let alive = true;
  let stopped = false;
  let working = false;
  let timer: number | undefined;
  // When the next read and the next ask may happen (ms); asks back off until the box makes progress.
  let readAt = 0;
  let askAt = 0;
  let asks = 0;
  const mountedAt = Date.now();
  // Why the last send did not go (no answer, box not ready): said until the next ask or until the
  // box says something new, so a read in between never turns it back into "waiting".
  let held: { word: StarterWaitWord; box: string } | null = null;
  const boxSays = (s: StarterStatus) => JSON.stringify([s.state, s.reason ?? null, s.detail ?? null, s.request_id ?? null, s.retry_after_unix ?? null, s.verified ?? null]);
  const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
  // An older app marked its one ask with "1": not a time, so the half hour starts when this one first asks.
  const since = () => { const v = Number(get(marker)); return Number.isSafeInteger(v) && v > 1e12 ? v : null; };
  // How long the person's own box did not answer reads: that time is not the starter box's, so it
  // is taken off its half hour. Kept with the first ask's time, so a restart keeps it too.
  const downKey = `${marker}:own_box_silent_ms`;
  let downSince: number | null = null;
  const downMs = () => { const v = Number(get(downKey)); return Number.isSafeInteger(v) && v > 0 ? v : 0; };
  const ownBoxAnswered = () => {
    if (downSince === null) return;
    const gone = Date.now() - downSince;
    downSince = null;
    if (since() !== null) { try { localStorage.setItem(downKey, String(downMs() + gone)); } catch { /* the half hour then counts it */ } }
  };
  /**
   * A closed lid: nobody was asked and nothing could come, so it is no part of the starter box's half
   * hour either. Looked at before and after everything that is waited for, as the lid can close inside a
   * read or an ask. Each look starts where the last one ended, so no sleep is taken off twice; while the
   * own box is silent, that stretch already holds the sleep (`ownBoxAnswered`).
   */
  let lookedAt = Date.now();
  const lidOpened = () => {
    const slept = clockJump(lookedAt, Date.now(), AUTO_POLL_MS, SLEPT_MS);
    lookedAt = Date.now();
    if (slept && downSince === null && since() !== null) { try { localStorage.setItem(downKey, String(downMs() + slept)); } catch { /* the half hour then counts it */ } }
  };
  // Refused for good: the reason (one of the node's fixed codes), once this request ended so.
  let final: { reason: StarterFinalReason | null } | null = null;
  /** The staying line after a final refusal, unless there is money to send, or (given once already) a channel. */
  const showFinal = () => {
    if (!final || !alive) return;
    const c = props.channels();
    // Money to send needs no line; given once already, a channel of any kind is that money.
    const none = c === 'funded' || (final.reason === 'already_served' && c !== null && c !== 'none');
    if (none) { if (starterWait()?.nodeId === props.nodeId) noteStarterWait(null); return; }
    noteStarterWait({ nodeId: props.nodeId, word: 'afvist', late: false, reason: final.reason });
  };
  createEffect(() => { props.channels(); showFinal(); });
  const publish = (word: StarterWaitWord | null) => {
    if (!alive) return;
    if (word === 'afvist') { showFinal(); return; }
    if (word === null) { if (starterWait()?.nodeId === props.nodeId) noteStarterWait(null); return; }
    const begun = since();
    // The own box not answering is never late: it is not the starter box's wait.
    const waited = begun === null ? 0 : Date.now() - begun - downMs() - (downSince === null ? 0 : Date.now() - downSince);
    noteStarterWait({ nodeId: props.nodeId, word, late: word !== 'klar' && word !== 'boks_svarer_ikke' && begun !== null && waited >= STARTER_LATE_MS });
  };
  const stop = (word: StarterWaitWord | null, s?: StarterStatus) => {
    if (word === 'afvist') final = { reason: starterFinalReason(s?.reason) };
    stopped = true;
    if (timer !== undefined) { window.clearInterval(timer); timer = undefined; }
    publish(word);
  };
  const backOff = (notBefore?: number) => {
    askAt = Math.max(Date.now() + AUTO_RETRY_MS[Math.min(asks, AUTO_RETRY_MS.length - 1)], notBefore ?? 0);
    asks += 1;
  };
  /** The first ask's time is kept, so a restart neither resets the half hour nor stops the asking. */
  const begin = () => {
    try {
      if (since() === null) localStorage.setItem(marker, String(Date.now()));
      return true;
    } catch { return false; }
  };
  const ask = async (next: Extract<AutoNext, { act: 'ask' }>, s: StarterStatus) => {
    if (inFlight.has(key)) return;
    if (!begin()) return;
    const saved = get(key);
    let nextId: () => string;
    if (next.id === 'same' && s.request_id) {
      nextId = () => s.request_id!;
    } else if (next.id === 'new') {
      // The ended request's id would only be answered with its refusal again. A saved id the box has
      // not shown yet (a send that got no answer) is the one to ask with.
      if (saved && saved === s.request_id) { try { localStorage.removeItem(key); } catch { return; } }
      nextId = () => get(key) ?? crypto.randomUUID();
    } else {
      nextId = () => saved ?? crypto.randomUUID();
    }
    held = null;
    const result = await writeAheadRequest(key, props.api, nextId);
    lidOpened();
    if (!alive || stopped) return;
    if (result.ok) {
      reconcileStoredRequest(key, result.status);
      backOff(next.notBefore);
      // The POST's answer is decided like a read's (`autoNext`): a final one stops here, and its line is its own.
      const after = autoNext(result.status);
      if (after.act === 'stop') { stop(after.word, result.status); return; }
      publish(after.word);
      return;
    }
    if (result.notReady && result.notReady !== 'money_not_ready') { stop(null); return; }
    backOff(next.notBefore);
    if (result.notReady === 'money_not_ready' || result.kind === 'request') {
      held = { word: result.notReady === 'money_not_ready' ? 'boks_ikke_klar' : 'intet_svar', box: boxSays(s) };
      publish(held.word);
    } else publish(next.word);
  };
  const poll = async () => {
    lidOpened();
    if (!alive || stopped || working) return;
    if (get(declined) != null) { stop(null); return; }
    // Money to send: nothing to wait for, and nothing to ask. Not for good: if it goes, so does this.
    if (props.channels() === 'funded') { publish(null); return; }
    const now = Date.now();
    if (now < readAt) return;
    readAt = now + (now - mountedAt < AUTO_FAST_MS ? AUTO_POLL_MS : AUTO_SLOW_POLL_MS) - 50;
    if (inFlight.has(key)) return;
    working = true;
    try {
      let s: StarterStatus;
      try { s = await props.api.current(); }
      catch {
        // The person's own box did not answer this read: said as that (never the starter box, never the
        // person who invited them), and kept off the starter box's half hour. The reads go on as before.
        lidOpened();
        downSince ??= Date.now();
        if (since() !== null || starterWait()?.nodeId === props.nodeId) publish('boks_svarer_ikke');
        return;
      }
      lidOpened();
      ownBoxAnswered();
      if (!alive || stopped) return;
      if (props.channels() === 'funded') { publish(null); return; }
      // No hub to ask: nothing is on its way.
      if (s.state === 'not_requested' && s.hub_configured !== true) { publish(null); return; }
      if (held && held.box !== boxSays(s)) held = null;
      const next = autoNext(s);
      if (next.act === 'stop') { stop(next.word, s); return; }
      if (next.act === 'wait') {
        // A channel in the list that is not active yet is the money being made ready.
        const word = props.channels() === 'not_active' ? 'aabner' : next.word;
        // The box is working on it: the next ask, if one is needed, starts from the first wait again.
        if (word === 'aabner') { asks = 0; askAt = 0; }
        publish(word);
        return;
      }
      if (get(declined) != null) { stop(null); return; }
      if (Date.now() < Math.max(askAt, next.notBefore ?? 0)) { publish(held?.word ?? next.word); return; }
      await ask(next, s);
    } finally { working = false; }
  };
  const now = () => { readAt = 0; void poll(); };
  onCleanup(() => {
    alive = false;
    stopped = true;
    if (timer !== undefined) window.clearInterval(timer);
    window.removeEventListener('focus', now);
    window.removeEventListener('online', now);
    document.removeEventListener('visibilitychange', now);
    if (starterWait()?.nodeId === props.nodeId) noteStarterWait(null);
  });
  onMount(() => {
    void poll();
    if (!alive || stopped) return;
    timer = window.setInterval(() => { void poll(); }, AUTO_POLL_MS);
    // After a sleep the timers may lag: waking, coming online or being shown reads at once.
    window.addEventListener('focus', now);
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', now);
  });
  return null;
}

function StarterStep(props: { nodeId: string; api: StarterApi; auto?: boolean } & Navigation) {
  // Scope intent to the identity, not an endpoint that can be repointed.
  const autoOn = () => props.auto ?? (import.meta.env.VITE_STARTER_AUTO === '1');
  const key = requestKey(props.nodeId);
  const declinedStorageKey = declinedKey(props.nodeId);
  const [status, setStatus] = createSignal<StarterStatus | null>(null);
  const [busy, setBusy] = createSignal(false);
  usePairingActivity(busy);
  const [error, setError] = createSignal<'read' | 'request' | 'storage' | null>(null);
  // Why the node would not send a request, in words. Only money_not_ready may be retried.
  const [notReady, setNotReady] = createSignal<StarterNotReady | null>(null);
  const setupBlocked = () => { const r = notReady(); return r !== null && r !== 'money_not_ready'; };
  const [now, setNow] = createSignal(Date.now());
  let alive = true;
  let reading = false;
  const [savedId, setSavedId] = createSignal<string | null>(null);
  const [declined, setDeclined] = createSignal(false);
  try {
    setSavedId(localStorage.getItem(key));
    if (autoOn()) setDeclined(localStorage.getItem(declinedStorageKey) != null);
  } catch { setError('storage'); }

  const accept = (next: StarterStatus, fromRequest = false) => {
    if (!alive) return;
    // A box that would not send says why only until a request exists: any request
    // state from the node replaces that line.
    if (next.state !== 'not_requested') setNotReady(null);
    // Storage is the shared source of truth across StarterAutoStep and StarterStep;
    // resync before checking olderTerminal so an adopted ID is not misclassified.
    let readFailed = false;
    try { setSavedId(localStorage.getItem(key)); } catch { readFailed = true; }
    // Retryable refusals are still a live lineage: the node creates successors.
    // The app continues to persist and replay the original owner request ID.
    // A POST response (including host-side 409 adoption) settles this intent.
    // Only a background read may be an older terminal result.
    const olderTerminal = !fromRequest && next.request_id !== savedId() && savedId() !== null && terminal(next);
    if (olderTerminal) {
      // A failed newer POST may not be visible yet. An older refusal must
      // never erase its write-ahead ID, including on the first restart poll.
      setError(readFailed ? 'storage' : 'request');
    } else {
      const storageFailed = reconcileStoredRequest(key, next);
      if (storageFailed) {
        setError('storage');
      } else {
        if (terminal(next)) setSavedId(null);
        else if (next.request_id) setSavedId(next.request_id);
        setError(null);
      }
    }
    setStatus(next);
  };
  const refresh = async () => {
    if (reading || busy() || inFlight.has(key)) return;
    reading = true;
    try { accept(await props.api.current()); }
    catch { if (alive) setError('read'); }
    finally { reading = false; }
  };
  onMount(() => {
    void refresh();
    const timer = window.setInterval(() => { setNow(Date.now()); void refresh(); }, 5000);
    onCleanup(() => window.clearInterval(timer));
  });
  createEffect(() => { if (status()?.hub_configured !== true) props.onHidden?.(); });
  onCleanup(() => { alive = false; props.onHidden?.(); });

  const send = async () => {
    if (!alive || !canAct() || busy() || reading || inFlight.has(key) || !status()?.hub_configured) return;
    setBusy(true);
    try {
      const result = await writeAheadRequest(
        key,
        props.api,
        () => savedId() ?? localStorage.getItem(key) ?? crypto.randomUUID(),
        setSavedId,
      );
      if (result.ok) { setNotReady(null); accept(result.status, true); }
      else if (result.notReady) {
        if (alive) { setNotReady(result.notReady); setSavedId(null); setError(null); }
      } else {
        if (alive) setNotReady(null);
        if (result.kind === 'storage' || alive) setError(result.kind);
      }
    } finally { if (alive) setBusy(false); }
  };
  const decline = () => {
    if (!alive || !autoOn() || !canAct() || busy() || inFlight.has(key) || savedId()) return;
    try { localStorage.setItem(declinedStorageKey, '1'); }
    catch { setError('storage'); return; }
    setDeclined(true);
    if (error() === 'storage') setError(null);
  };
  const words = createMemo(() => {
    const s = status();
    if (!s) return '';
    // Said only while the app's own automatic request runs for this box: then it does ask again.
    const again = (text: string) => (starterAutoRunsFor(props.nodeId) ? `${text.replace(/[^.!?]$/, '$&.')} ${t('starterTriesAgain')}` : text);
    if (adopting(s)) return t('starterWaiting');
    if (scheduled(s)) {
      const retry = t('starterRetrying', Math.max(0, Math.ceil((s.retry_after_unix! * 1000 - now()) / 60000)));
      const why = reasonSentence(s.reason);
      return why ? `${t(why)} ${retry}` : retry;
    }
    if (s.detail === 'auto_retry_exhausted') return again(t('starterFailed'));
    if (confirmed(s)) return t('starterReady');
    if (s.state === 'opening' || s.state === 'ready') return t('starterOpening');
    if (s.state === 'refused' && reasonSentence(s.reason)) return again(refusedWords(s.reason));
    // Refused for good: whom to ask, said here too (already given once is said by its own reason).
    if (s.state === 'refused' && s.reason !== 'already_served' && (!s.reason || !PASSING.has(s.reason))) {
      return `${refusedWords(s.reason).replace(/[^.!?]$/, '$&.')} ${t('starterGaveNone')}`;
    }
    if (s.state === 'refused') return refusedWords(s.reason);
    if (s.state === 'requested' && s.detail && SILENT.has(s.detail)) return again(t('starterNoAnswer'));
    if (s.state === 'requested') return t(s.detail ? 'starterWaiting' : 'starterRequested');
    return '';
  });
  const canAct = () => {
    const s = status();
    return s && !confirmed(s) && !scheduled(s) && !adopting(s) && !setupBlocked()
      && (s.state === 'refused' || s.state === 'not_requested' || error() === 'request' || error() === 'read'
        || s.detail === 'delivery_retry_exhausted' || s.detail === 'hub_silent_24h');
  };
  const RequestButton = () => (
    <button type="button" class="primary soft" disabled={busy()}
      ref={el => queueMicrotask(() => el.isConnected && el.focus())} onClick={() => void send()}>
      {t(savedId() ? 'starterRetry' : status()?.state === 'refused' ? 'starterAgain' : status()?.state !== 'not_requested' ? 'starterRetry' : 'starterGet')}
    </button>
  );
  return <Show when={status()?.hub_configured === true}>
    <Show when={props.open !== false} fallback={
      <button type="button" class="link" data-starter-entry onClick={() => props.onOpen?.()}>{t('starterTitle')}</button>
    }>
    <section class="wallet-section" aria-label={t('starterTitle')} data-starter-balance>
      <h2>{t('starterTitle')}</h2>
      <p class="hint">{t('starterFree')}</p>
      <Show when={status()?.hub_alias}>{alias => <p data-starter-hub>{alias()}</p>}</Show>
      <p role="status" aria-live="polite">{words()}</p>
      {/* The first channel is when channel money first exists: say what the recovery phrase does not bring back by itself. */}
      <Show when={status()?.state === 'opening' || status()?.state === 'ready'}>
        <p class="hint" data-phrase-brings-back>{t('obPhraseBringsBack')}</p>
      </Show>
      <Show when={status() && confirmed(status()!)} fallback={<p class="hint">{t('starterPending')}</p>}>
        <Show when={Number.isSafeInteger(status()?.push_sats) && status()!.push_sats! >= 0}>
          <p>{t('starterReceived', amount(status()!.push_sats! * 1000, 'down'))} <TestMoneyMark /></p>
        </Show>
        <p class="hint">{t('starterSpendable')}</p>
      </Show>
      <Show when={notReady()}>{(r) => <p class="err-note" role="status" data-starter-not-ready={r()}>{t(NOT_READY_WORDS[r()])}</p>}</Show>
      <Show when={error()}><p class="err-note" role="status">{t(error() === 'storage' ? 'starterStorageError' : error() === 'read' ? 'starterReadError' : 'starterRequestError')}</p></Show>
      <Show when={autoOn() && declined() && !savedId() && status()?.state === 'not_requested'}>
        <p class="hint" data-starter-declined>{t('starterDeclined')}</p>
      </Show>
      <Show when={canAct()}>
        <Show when={autoOn()} fallback={<RequestButton />}>
          <div class="row">
            <RequestButton />
            <Show when={!savedId() && !declined() && status()?.state === 'not_requested'}>
              <button type="button" class="quiet" data-starter-decline disabled={busy()} onClick={decline}>
                {t('starterNotNow')}
              </button>
            </Show>
          </div>
        </Show>
      </Show>
    </section>
    </Show>
  </Show>;
}
