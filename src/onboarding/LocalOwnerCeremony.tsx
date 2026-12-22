import { t } from '../i18n';
import { hostText } from '../control/hostCopy';
import { DelayedSpinner } from '../control/DelayedSpinner';
import { createSignal, For, onCleanup, onMount, Show, untrack } from 'solid-js';
import { usePairingActivity } from '../pairingActivity';
import { invoke } from '@tauri-apps/api/core';
import { LocalTrustDisclosure } from './LocalTrustDisclosure';
import { trustInSetup } from './trustInSetup';
import { BACKUP_TOUCH_ID_REASON } from './backupSheet';
export interface PendingOwner {
  ceremony_id: string; node_id: string; mnemonic: string;
  backup_check: number[]; expires_at: number;
}
export interface OwnerApi {
  create(): Promise<PendingOwner>;
  cancel(ceremonyId?: string): Promise<void>;
  finalize(words: string[]): Promise<void>;
  reconcile(): Promise<void>;
  /** Restore an existing identity from its recovery phrase (host `identity_restore`). */
  restore(mnemonic: string): Promise<void>;
}
export const ownerApi: OwnerApi = {
  create: () => invoke('local_owner_create'),
  cancel: (ceremony_id) => invoke('local_owner_cancel', { ceremony_id }),
  finalize: (backup_words) => invoke('local_owner_finalize', { backup_words }),
  reconcile: () => invoke('local_owner_reconcile'),
  restore: async (mnemonic) => { await invoke('identity_restore', { mnemonic }); },
};

/** The longest a pending phrase may wait before it is discarded. */
const SETUP_LIMIT_MS = 30 * 60 * 1000;
/** While the box is waited for: from here the page says it is taking longer. A UI cue, not a result. */
export const SETUP_LONGER_MS = 20_000;
/** From here a box whose identity is committed is said to be set up and still finding the network. */
export const SETUP_NO_CHAIN_MS = 70_000;

/** The only renderer surface allowed to receive a newly generated phrase.
 * No persistence, logging or clipboard. JS/IPC copies cannot be physically zeroized. */
export function LocalOwnerCeremony(props: {
  api?: OwnerApi; onComplete: () => void;
  /** False on a Mac without usable Touch ID: set up, but no spending approvals. */
  touchId?: boolean;
  /** Only a signed package hides the unsigned-build note. */
  keychainProtected?: boolean;
  /** Initial action chosen when setting up this Mac; read once on mount. */
  start?: 'create' | 'restore' | null;
  /** Called once on mount when a non-null `start` intent has been consumed. */
  onStartUsed?: () => void;
  /** Called with the created node id before finalize is awaited when the local trust disclosure was shown for that press. */
  onTrustPending?: (nodeId: string) => void;
  /** Called if finalize rejects after `onTrustPending` ran, whether or not the ceremony is still mounted. */
  onTrustPendingCancelled?: () => void;
  /** Called with the created node id after finalize resolves when the local trust disclosure was shown for that press. */
  onTrustReadInSetup?: (nodeId: string) => void;
  /**
   * Called just before a finalize, restore or reconcile call is awaited, and
   * whether or not this ceremony is still mounted when it returns: a status
   * poll can remove the ceremony while the host is finishing.
   */
  onFinishing?: () => void;
  /** Called when that call rejects, mounted or not. */
  onFinishFailed?: () => void;
  /** The host says the identity is committed on this Mac and its box is starting (`setup_box_starting`). */
  boxCommitted?: boolean;
}) {
  usePairingActivity(() => true);
  const api = props.api ?? ownerApi;
  const touchId = () => props.touchId !== false;
  const showTrustDisclosure = () => trustInSetup() && touchId();
  const initialStart = untrack(() => props.start);
  const [step, setStep] = createSignal<'start' | 'phrase' | 'backup' | 'restore' | 'uncertain' | 'done'>(
    initialStart === 'restore' ? 'restore' : 'start',
  );
  const [restoreWords, setRestoreWords] = createSignal('');
  const [phrase, setPhrase] = createSignal('');
  const [indices, setIndices] = createSignal<number[]>([]);
  const [busy, setBusy] = createSignal(false);
  // The confirm is out: the box is being written and restarted. Say so, not "not confirmed".
  const [finishing, setFinishing] = createSignal(false);
  const [error, setError] = createSignal('');
  // How long the box has been waited for: words that change, never a count.
  const [waited, setWaited] = createSignal<0 | 1 | 2>(0);
  let waitTimers: ReturnType<typeof setTimeout>[] = [];
  const stopWaiting = () => { waitTimers.forEach(clearTimeout); waitTimers = []; setWaited(0); };
  const startWaiting = () => {
    stopWaiting();
    waitTimers = [setTimeout(() => setWaited(1), SETUP_LONGER_MS), setTimeout(() => setWaited(2), SETUP_NO_CHAIN_MS)];
  };
  const waitingLine = () => waited() === 2 && props.boxCommitted ? 'obLocalSetupNoChain' as const
    : waited() >= 1 ? 'obLocalSetupLonger' as const : 'obLocalSetupFinishing' as const;
  let words = ['', '', ''];
  let ceremonyId: string | undefined;
  let pendingNodeId: string | undefined;
  let root: HTMLElement | undefined;
  let alive = true;
  let expired = false;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  // The same deadline the expiry timer uses, shown as minutes left so the
  // limit is never a surprise. Ticks every 15 s while a phrase is pending.
  const [deadline, setDeadline] = createSignal<number | null>(null);
  const [nowMs, setNowMs] = createSignal(Date.now());
  let tick: ReturnType<typeof setInterval> | undefined;
  const disarmExpiry = () => { clearTimeout(expiryTimer); clearInterval(tick); setDeadline(null); };
  const minutesLeft = () => {
    const at = deadline();
    // Never more than the 30-minute limit, whatever the clock did between samples.
    return at === null ? null : Math.min(SETUP_LIMIT_MS / 60_000, Math.max(0, Math.ceil((at - nowMs()) / 60_000)));
  };
  const clearSecrets = () => {
    setPhrase(''); setRestoreWords(''); words.fill('');
    root?.querySelectorAll('input').forEach(input => { input.value = ''; });
  };
  const clear = () => {
    clearSecrets();
    pendingNodeId = undefined;
  };
  onCleanup(() => { alive = false; disarmExpiry(); stopWaiting(); clear(); });
  const run = async (action: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true); setError('');
    try { await action(); } catch (e) { if (alive) setError(hostText(String(e))); }
    finally { if (alive) setBusy(false); }
  };
  const create = () => run(async () => {
    clear();
    expired = false;
    const reply = await api.create();
    if (alive) {
      ceremonyId = reply.ceremony_id;
      pendingNodeId = reply.node_id?.trim() ? reply.node_id : undefined;
      setIndices(reply.backup_check); setPhrase(reply.mnemonic); setStep('phrase');
      disarmExpiry();
      // One clock sample for the limit, the deadline and the first display.
      const at = Date.now();
      const left = Math.max(0, Math.min(SETUP_LIMIT_MS, reply.expires_at * 1000 - at));
      setNowMs(at); setDeadline(at + left);
      tick = setInterval(() => setNowMs(Date.now()), 15_000);
      expiryTimer = setTimeout(() => {
        expired = true; disarmExpiry();
        // The words are out and the box may hold them: its answer says what became of them.
        if (finishing()) return;
        clear(); setStep('uncertain'); setError(t('obLocalSetupExpired'));
      }, left);
    }
    reply.mnemonic = '';
    // An unmounted screen must not retain a pending phrase it never showed.
    if (!alive) await api.cancel(reply.ceremony_id);
  });
  // The automatic create relies on the host storing no_touch_id before it
  // starts the node (run_local_node in src-tauri/src/app.rs), so the ceremony
  // cannot mount before Touch ID is known; a change to that start order must
  // be checked against this.
  onMount(() => {
    if (initialStart === 'create' || initialStart === 'restore') props.onStartUsed?.();
    if (initialStart === 'create' && untrack(touchId)) void create();
  });
  const cancel = () => run(async () => {
    clear(); setStep('uncertain');
    await api.cancel(ceremonyId);
    ceremonyId = undefined;
    if (alive) { disarmExpiry(); setStep('start'); setError(t('obLocalSetupCancelled')); }
  });
  const finalize = () => run(async () => {
    const disclosureShown = step() === 'backup' && showTrustDisclosure();
    const nodeId = pendingNodeId;
    const trustNodeId = disclosureShown && !expired ? nodeId : undefined;
    const submitted = words.map(w => w.trim().toLowerCase());
    clear(); setStep('uncertain'); setFinishing(true); startWaiting();
    try {
      if (trustNodeId) props.onTrustPending?.(trustNodeId);
      props.onFinishing?.();
      await api.finalize(submitted);
      if (alive) {
        disarmExpiry();
        setStep('done');
        if (disclosureShown && !expired && nodeId) props.onTrustReadInSetup?.(nodeId);
      }
      // The host finished it: report it even if a status poll has already
      // taken this screen away, or the setup this Mac did is never counted.
      props.onComplete();
    } catch (e) {
      props.onFinishFailed?.();
      // Mounted or not, like onFinishFailed: a status poll can remove this
      // screen while the call is out, and the pending trust read must not
      // outlive a finalize that failed.
      if (trustNodeId) props.onTrustPendingCancelled?.();
      throw e;
    } finally { submitted.fill(''); if (alive) { setFinishing(false); stopWaiting(); } }
  });
  // The phrase is read once, cleared from the field at once, and handed to the
  // host, which passes it to the node only. Nothing keeps or logs it.
  const restore = (event: Event) => {
    event.preventDefault();
    const value = restoreWords().trim();
    clear();
    if (!value) { setError(t('obEnterRecovery')); return; }
    void run(async () => {
      props.onFinishing?.();
      try { await api.restore(value); } catch (e) { props.onFinishFailed?.(); throw e; }
      if (alive) { disarmExpiry(); setStep('done'); }
      props.onComplete();
    });
  };
  return <section ref={root} class="panel" aria-label={t('obSetupMacOwner')} data-local-owner>
    <h2>{t('obSetupMacOwner')}</h2>
    <p>{touchId() ? t('obRecoveryControlsIdentity') : t('obRecoveryControlsIdentityNoTouchId')}</p>
    <Show when={!touchId()}><p role="note" data-owner-no-touch-id>{t('obOwnerNoTouchId')}</p></Show>
    <Show when={props.keychainProtected !== true}><p data-owner-unsigned-note>{t('obUnsignedPreview')}</p></Show>
    <Show when={step() === 'start'}>
      <p>{t('obCreateIdentityHint')}</p>
      <button disabled={busy()} onClick={create}>{t('obCreateIdentity')}</button>
      <p class="hint">{t('obOwnerRestoreHint')}</p>
      <button class="quiet" data-owner-restore-open disabled={busy()} onClick={() => { setError(''); setStep('restore'); }}>
        {t('obRestoreIdentity')}</button>
    </Show>
    <Show when={step() === 'restore'}>
      <form onSubmit={restore}>
        <label for="owner-restore-phrase">{t('obRecoveryLabel')}</label>
        <input id="owner-restore-phrase" type="password" autocomplete="off" autocapitalize="none" spellcheck={false}
          disabled={busy()} value={restoreWords()} onInput={e => setRestoreWords(e.currentTarget.value)} />
        <p class="hint">{t('obOwnerRestoreNote')}</p>
        <p class="hint" data-phrase-brings-back>{t('obPhraseBringsBack')}</p>
        <button type="submit" class="quiet" data-owner-restore-submit disabled={busy()}>
          {busy() ? t('obRestoring') : t('obRestore')}</button>
        <button type="button" class="quiet" disabled={busy()} onClick={() => { clear(); setError(''); setStep('start'); }}>
          {t('obCancel')}</button>
      </form>
    </Show>
    <Show when={step() === 'phrase'}>
      <h3>{t('obWriteRecovery')}</h3>
      <p>{t('obRecoveryShownOnce')}</p>
      <p data-phrase-brings-back>{t('obPhraseBringsBack')}</p>
      <Show when={minutesLeft() !== null}>
        <p class="hint" role="timer" aria-live="off" data-setup-time-left>{minutesLeft()! > 1 ? t('obTimeLeftMinutes', minutesLeft()!) : t('obTimeLeftLastMinute')}</p>
      </Show>
      <p class="recovery-phrase" style={{ 'user-select': 'none', 'overflow-wrap': 'anywhere', 'line-height': '2' }}>{phrase()}</p>
      <button disabled={busy()} onClick={() => { clearSecrets(); setStep('backup'); }}>{t('obWroteItDown')}</button>
    </Show>
    <Show when={step() === 'backup'}>
      <p>{t('obEnterThreeOrdered')}</p>
      <Show when={minutesLeft() !== null}>
        <p class="hint" role="timer" aria-live="off" data-setup-time-left>{minutesLeft()! > 1 ? t('obTimeLeftMinutes', minutesLeft()!) : t('obTimeLeftLastMinute')}</p>
      </Show>
      <For each={indices()}>{(index, i) => <div>
        <label for={`backup-${i()}`}>{t('obBackupWord', index + 1)}</label>
        {/* Visible on purpose: the owner checks the words they typed. The full phrase is already cleared. */}
        <input id={`backup-${i()}`} data-backup-word type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck={false}
          onInput={e => { words[i()] = (e.target as HTMLInputElement).value; }} disabled={busy()} />
      </div>}</For>
      <Show when={showTrustDisclosure()} fallback={<p data-custody-sentence>{t('obLocalTrustShort')}</p>}>
        <LocalTrustDisclosure data-gate="g6-local-trust-in-setup">
          <p>{t('obLocalTrustInSetup')}</p>
        </LocalTrustDisclosure>
      </Show>
      <Show when={touchId()} fallback={<button type="button" data-backup-confirm disabled={busy()} onClick={finalize}>{t('obConfirmBackup')}</button>}>
        {/* One button. The sheet's own words are on this screen, so the sheet is not a second decision. There is no way past it here: on a Mac set up with Touch ID the host always asks. */}
        <div data-touch-id-offer>
          <p data-backup-sheet-text>{t('obBackupTouchIdAsks', BACKUP_TOUCH_ID_REASON)}</p>
          <p data-touch-id-once>{t('obTouchIdOnce')}</p>
          <div class="form-actions">
            <button type="button" data-backup-confirm disabled={busy()} onClick={finalize}>{t('obConfirmBackupTouchId')}</button>
          </div>
        </div>
      </Show>
    </Show>
    <Show when={step() === 'uncertain' && finishing()}>
      <div class="state" data-owner-waiting>
        <DelayedSpinner decorative />
        <p role="status" data-owner-finishing>{t(waitingLine())}</p>
      </div>
    </Show>
    <Show when={step() === 'uncertain' && !finishing()}>
      <p>{t('obLocalSetupUncertain')}</p>
      <button disabled={busy()} onClick={() => run(async () => {
        props.onFinishing?.();
        setFinishing(true); startWaiting();
        try { await api.reconcile(); } catch (e) { props.onFinishFailed?.(); throw e; }
        finally { if (alive) { setFinishing(false); stopWaiting(); } }
        if (alive) { disarmExpiry(); setStep('done'); props.onComplete(); }
      })}>{t('obCheckNodeContinue')}</button>
    </Show>
    <Show when={step() !== 'start' && step() !== 'restore' && step() !== 'done'}>
      <button class="quiet" disabled={busy()} onClick={cancel}>{t('obCancelSetup')}</button>
    </Show>
    <Show when={step() === 'done'}><p>{t('obIdentitySaved')}</p></Show>
    <Show when={error()}><p role="alert">{error()}</p></Show>
  </section>;
}
