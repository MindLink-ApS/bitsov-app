import { TestMoneyMark } from './testMoney';
import { usePairingActivity } from '../pairingActivity';
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { t, type CopyKey } from '../i18n';
import { amount } from './format';
import { localSetupCompletedFor } from './setupSession';
import { starterNotReady, type StarterApi, type StarterNotReady, type StarterStatus } from './starter';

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
  return key ? `${t('starterRefused')}. ${t(key)}` : t('starterRefused');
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

/** Fire-once starter balance request behind VITE_STARTER_AUTO; renders nothing visible. */
export function StarterAutoRequest(props: StarterBalanceProps & { setupDone?: boolean }) {
  const active = () => {
    if (!(props.auto ?? (import.meta.env.VITE_STARTER_AUTO === '1'))) return false;
    const nodeId = eligibleNodeId(props);
    if (!nodeId) return false;
    return (props.setupDone ?? localSetupCompletedFor(nodeId)) ? nodeId : false;
  };
  return <Show when={active()} keyed>{nodeId => <StarterAutoStep nodeId={nodeId} api={props.api} />}</Show>;
}

const AUTO_POLL_MS = 5000;
const AUTO_MAX_WAIT_MS = 10 * 60 * 1000;

function StarterAutoStep(props: { nodeId: string; api: StarterApi }) {
  const key = requestKey(props.nodeId);
  const marker = autoMarkerKey(props.nodeId);
  const declined = declinedKey(props.nodeId);
  let alive = true;
  let stopped = false;
  let reading = false;
  let timer: number | undefined;
  const stop = () => {
    stopped = true;
    if (timer !== undefined) { window.clearInterval(timer); timer = undefined; }
  };
  const decidedByStorage = () => {
    try {
      return localStorage.getItem(key) != null
        || localStorage.getItem(marker) != null
        || localStorage.getItem(declined) != null;
    } catch { return true; }
  };
  onCleanup(() => { alive = false; stop(); });
  onMount(() => {
    const startedAt = Date.now();
    const expired = () => Date.now() - startedAt >= AUTO_MAX_WAIT_MS;
    const poll = async () => {
      if (!alive || stopped) return;
      if (expired()) { stop(); return; }
      if (reading) return;
      if (inFlight.has(key) || decidedByStorage()) { stop(); return; }
      reading = true;
      let status: StarterStatus;
      try { status = await props.api.current(); }
      catch {
        if (!alive || stopped || expired() || inFlight.has(key) || decidedByStorage()) stop();
        return;
      } finally { reading = false; }
      if (!alive || stopped || expired()) { stop(); return; }
      if (status.state !== 'not_requested') { stop(); return; }
      if (status.hub_configured !== true) {
        if (inFlight.has(key) || decidedByStorage()) stop();
        return;
      }
      stop();
      if (inFlight.has(key)) return;
      try {
        if (localStorage.getItem(key) != null || localStorage.getItem(marker) != null || localStorage.getItem(declined) != null) return;
        localStorage.setItem(marker, '1');
      } catch { return; }
      const result = await writeAheadRequest(key, props.api, () => crypto.randomUUID());
      if (result.ok) reconcileStoredRequest(key, result.status);
    };
    void poll();
    if (alive && !stopped) timer = window.setInterval(() => { void poll(); }, AUTO_POLL_MS);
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
    if (adopting(s)) return t('starterWaiting');
    if (scheduled(s)) return t('starterRetrying', Math.max(0, Math.ceil((s.retry_after_unix! * 1000 - now()) / 60000)));
    if (s.detail === 'auto_retry_exhausted') return t('starterFailed');
    if (confirmed(s)) return t('starterReady');
    if (s.state === 'opening' || s.state === 'ready') return t('starterOpening');
    if (s.state === 'refused') return refusedWords(s.reason);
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
