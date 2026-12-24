import { composingKey } from '../composingKey';
import { t } from '../i18n';
import { hostText } from '../control/hostCopy';
import { createEffect, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import { usePairingActivity } from '../pairingActivity';
import { invoke } from '@tauri-apps/api/core';
import { LocalTrustDisclosure } from './LocalTrustDisclosure';
import { trustInSetup } from './trustInSetup';
import { backupRefusal, touchNotReady, type NotCommitted } from './backupCheck';
import { createSetupWait, SetupWaitLine } from './SetupWait';
import { clearSetupBegun, markSetupBegun, setupBegunBefore } from './setupBegun';
import { createWordsCover, ScreenSeen, WordsCovered } from './wordsCover';
import './setupPage.css';
/** One plain line per fixed reason the host gave for a confirm that stopped before the commit. */
const NOT_COMMITTED_LINE = {
  cancelled: 'obTouchIdCancelled', unavailable: 'obTouchIdUnavailable', locked: 'obTouchIdLocked', refused: 'obTouchIdKeyNotSaved',
} as const satisfies Record<NotCommitted, string>;
export interface PendingOwner {
  ceremony_id: string; node_id: string; mnemonic: string;
  backup_check: number[]; expires_at: number;
}
export interface OwnerApi {
  /** `withoutTouchId`: the person said this Mac has none, on the page that says what that means. */
  create(withoutTouchId?: boolean): Promise<PendingOwner>;
  cancel(ceremonyId?: string): Promise<void>;
  finalize(words: string[]): Promise<void>;
  reconcile(): Promise<void>;
  /** Restore an existing identity from its recovery phrase (host `identity_restore`). */
  restore(mnemonic: string): Promise<void>;
}
export const ownerApi: OwnerApi = {
  create: (without) => without ? invoke('local_owner_create', { without_touch_id: true }) : invoke('local_owner_create'),
  cancel: (ceremony_id) => invoke('local_owner_cancel', { ceremony_id }),
  finalize: (backup_words) => invoke('local_owner_finalize', { backup_words }),
  reconcile: () => invoke('local_owner_reconcile'),
  restore: async (mnemonic) => { await invoke('identity_restore', { mnemonic }); },
};

/** The longest a pending phrase may wait before it is discarded. */
const SETUP_LIMIT_MS = 30 * 60 * 1000;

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
  /**
   * The host says no box and no identity is on this computer (`returning` false). Only then may
   * the start page say that the paper of an unfinished set-up is worthless; in doubt, nothing.
   */
  noBoxHere?: boolean;
  /** True while the phrase, its check or the wait after it is the whole page: nothing else shows beside it. */
  onWholePage?: (whole: boolean) => void;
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
  // How long the box has been waited for.
  const { start: startWaiting, stop: stopWaiting, line: waitingLine } = createSetupWait(() => props.boxCommitted === true);
  // What is wrong with each typed word, by its place; and that the three are not from this phrase.
  const [wordErrors, setWordErrors] = createSignal<Partial<Record<number, 'missing' | 'misspelt'>>>({});
  const [mismatch, setMismatch] = createSignal(false);
  const [creating, setCreating] = createSignal(false);
  // How often the box said no to the words of this phrase: a paper that is wrong never fits.
  const [refusals, setRefusals] = createSignal(0);
  // A set-up here showed its words and was not finished: the paper from then fits nothing.
  const [begunBefore, setBegunBefore] = createSignal(setupBegunBefore());
  // Said only when it is known: the words were never sent, and the host has no box or identity here.
  const sayBegunBefore = () => begunBefore() && props.noBoxHere === true && props.boxCommitted !== true;
  // Once: shown, the flag is gone, so a later start does not repeat it.
  createEffect(() => { if (sayBegunBefore()) clearSetupBegun(); });
  // Nothing was set up and the time ran out while Touch ID was asking: only the expired page.
  const [lapsed, setLapsed] = createSignal(false);
  // Touch ID cannot be used now: nothing goes on by itself. `none`: the person said this Mac has none, and
  // reads what such a box can do before it is made.
  const [touchAsk, setTouchAsk] = createSignal<null | 'not_ready' | 'none'>(null);
  // Cancel on the words or their check asks first: what is on the paper fits nothing after it.
  // It belongs to the page it was asked on. (No effect of its own on `step`: the one that puts the
  // keyboard on a new page depends on the order they run in.)
  const [cancelAskedOn, setCancelAskedOn] = createSignal<'phrase' | 'backup' | null>(null);
  const cancelAsked = () => cancelAskedOn() !== null && cancelAskedOn() === step();
  const askCancel = (ask: boolean) => {
    const now = step();
    setCancelAskedOn(ask && (now === 'phrase' || now === 'backup') ? now : null);
    // The button that was pressed is gone: the keyboard goes to the one that keeps everything, and back.
    queueMicrotask(() => root?.querySelector<HTMLElement>(ask ? '[data-cancel-keep]' : '[data-cancel-setup]')?.focus());
  };
  const wordsCover = createWordsCover(() => step() === 'phrase');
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
  onCleanup(() => { alive = false; disarmExpiry(); clear(); });
  const run = async (action: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true); setError('');
    try { await action(); } catch (e) { if (alive) setError(hostText(String(e))); }
    finally { if (alive) setBusy(false); }
  };
  const create = (withoutTouchId = false) => run(async () => {
    clear();
    expired = false;
    setMismatch(false); setWordErrors({}); setRefusals(0); setBegunBefore(false); setLapsed(false); setTouchAsk(null); setCancelAskedOn(null);
    setCreating(true);
    let reply: PendingOwner;
    try { reply = await (withoutTouchId ? api.create(true) : api.create()); } catch (e) {
      if (alive) setCreating(false);
      if (!touchNotReady(String(e))) throw e;
      if (alive) setTouchAsk('not_ready');
      return;
    }
    if (alive) {
      ceremonyId = reply.ceremony_id;
      pendingNodeId = reply.node_id?.trim() ? reply.node_id : undefined;
      // The step first, so the page is never given back in between.
      setIndices(reply.backup_check); setPhrase(reply.mnemonic); setStep('phrase'); setCreating(false);
      // Only that words were shown here: a quit before the end makes them worthless.
      markSetupBegun();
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
    clear(); setLapsed(false); setStep('uncertain');
    await api.cancel(ceremonyId);
    ceremonyId = undefined;
    clearSetupBegun();
    if (alive) { disarmExpiry(); setStep('start'); setError(t('obLocalSetupCancelled')); }
  });
  const field = (at: number) => root?.querySelectorAll<HTMLInputElement>('[data-backup-word]')[at];
  // One thing at a time: the page starts at its top, and a screen reader at its title.
  const whole = () => creating() || !['start', 'restore'].includes(step());
  createEffect(() => props.onWholePage?.(whole()));
  onCleanup(() => props.onWholePage?.(false));
  // After the step's own work: a field takes no focus while it is still switched off.
  let arrived = false;
  createEffect(on(step, () => { arrived = true; }, { defer: true }));
  createEffect(on([step, busy], ([now, working]) => {
    if (!arrived || (working && now !== 'uncertain')) return;
    arrived = false;
    if (!whole()) return;
    queueMicrotask(() => {
      const page = root?.closest('.first-run');
      if (page) page.scrollTop = 0;
      // Touch ID said no: the same press again is what is next, and its reason stands beside it.
      if (now === 'backup' && error()) {
        root?.querySelector<HTMLElement>('[data-backup-confirm]')?.focus();
        root?.querySelector('[data-confirm-refused]')?.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      const wrong = [0, 1, 2].find(i => wordErrors()[i]);
      (now === 'backup' ? field(wrong ?? 0) : root?.querySelector<HTMLElement>('h1'))?.focus({ preventScroll: true });
    });
  }, { defer: true }));
  // The words and what covers them take each other's place: a screen reader is put at the new title.
  createEffect(on(wordsCover.cover, () => {
    if (step() !== 'phrase') return;
    queueMicrotask(() => { if (alive) root?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true }); });
  }, { defer: true }));
  /** Enter goes to the next word, then to the button. It never confirms: the notice is confirmed by the button alone. */
  const nextWord = (event: KeyboardEvent, at: number) => {
    if (event.key !== 'Enter' || composingKey(event)) return;
    event.preventDefault();
    if (event.repeat) return;
    if (at < 2) field(at + 1)?.focus();
    else root?.querySelector<HTMLElement>('[data-backup-confirm]')?.focus();
  };
  const confirmWords = () => {
    if (busy()) return;
    const missing = [0, 1, 2].filter(i => !words[i].trim());
    if (missing.length) {
      setMismatch(false);
      setWordErrors(Object.fromEntries(missing.map(i => [i, 'missing' as const])));
      field(missing[0])?.focus();
      return;
    }
    void finalize();
  };
  const finalize = () => run(async () => {
    const disclosureShown = step() === 'backup' && showTrustDisclosure();
    const nodeId = pendingNodeId;
    const trustNodeId = disclosureShown && !expired ? nodeId : undefined;
    const submitted = words.map(w => w.trim().toLowerCase());
    clear(); setWordErrors({}); setMismatch(false); setCancelAskedOn(null);
    setStep('uncertain'); setFinishing(true); startWaiting();
    try {
      if (trustNodeId) props.onTrustPending?.(trustNodeId);
      props.onFinishing?.();
      // From here the words may be valid: only the host's proven "not committed" says otherwise.
      clearSetupBegun();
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
      const refused = backupRefusal(String(e));
      // Proven: nothing was sent from this Mac, so these words fit nothing if the set-up stops here.
      if (refused?.kind === 'notCommitted') markSetupBegun();
      // Refused, so nothing was set up, and the time ran out while the words were out: now it is so.
      // Only the expired page with its one button (Cancel), never "not confirmed yet, check".
      if (refused && alive && expired) { setLapsed(true); setError(t('obLocalSetupExpired')); return; }
      if (!refused || !alive || expired) throw e;
      if (refused.kind === 'gone') {
        disarmExpiry(); ceremonyId = undefined; clearSetupBegun();
        setStep('start'); setError(t('obPhraseGone'));
        return;
      }
      // Nothing was set up and the box still holds this phrase: the page as it was before the
      // press, with what was typed, to compare with the paper.
      words = [...submitted];
      pendingNodeId = nodeId;
      // Stopped on this Mac before anything was sent (Touch ID cancelled, not usable, or
      // the key not kept): the same words are confirmed again with one press, and the time
      // left goes on. Not a refusal of the paper, so it does not count towards one.
      if (refused.kind === 'notCommitted') {
        setStep('backup'); setError(t(NOT_COMMITTED_LINE[refused.why]));
        return;
      }
      if (refused.kind === 'mismatch') setMismatch(true);
      else setWordErrors(Object.fromEntries(refused.at.map(i => [i, 'misspelt' as const])));
      setRefusals(n => n + 1);
      setStep('backup');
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
      clearSetupBegun();
      if (alive) { disarmExpiry(); setStep('done'); }
      props.onComplete();
    });
  };
  const timeLeft = () => <Show when={minutesLeft() !== null}>
    <p class="hint" role="timer" aria-live="off" data-setup-time-left>{minutesLeft()! > 1 ? t('obTimeLeftMinutes', minutesLeft()!) : t('obTimeLeftLastMinute')}</p>
  </Show>;
  const notes = () => <>
    <Show when={!touchId()}><p role="note" class="hint" data-owner-no-touch-id>{t('obOwnerNoTouchId')}</p></Show>
    <Show when={props.keychainProtected !== true}><p class="hint" data-owner-unsigned-note>{t('obUnsignedPreview')}</p></Show>
  </>;
  const noRepeat = (e: KeyboardEvent) => { if (e.repeat) e.preventDefault(); };
  // Why the press before did not go through stands right under the button that was pressed.
  const confirmButton = (label: 'obConfirmBackup' | 'obConfirmBackupTouchId') => <>
    <button type="button" class="primary" data-backup-confirm disabled={busy()} aria-describedby={error() ? 'backup-confirm-refused' : undefined} onKeyDown={noRepeat} onClick={confirmWords}>{t(label)}</button>
    <Show when={error()}><p class="err-note" role="alert" id="backup-confirm-refused" data-confirm-refused>{error()}</p></Show>
  </>;
  const head = (title: string, lede?: string) => <header class="ob-head">
    <h1 tabindex="-1">{title}</h1>
    <Show when={lede}><p class="lede">{lede}</p></Show>
  </header>;
  return <section ref={root} classList={{ panel: !whole(), 'setup-page': whole() }} aria-label={t('obSetupMacOwner')} data-local-owner>
    <Show when={!whole()}>
      <h2>{t('obSetupMacOwner')}</h2>
      <p>{touchId() ? t('obRecoveryControlsIdentity') : t('obRecoveryControlsIdentityNoTouchId')}</p>
      {notes()}
    </Show>
    <Show when={creating()}>
      {head(t('obSetUpMacTitle'))}
      <p role="status" data-owner-creating>{t('obMakingPhrase')}</p>
    </Show>
    <Show when={step() === 'start' && !creating() && touchAsk() === 'not_ready'}>
      <div data-touch-not-ready>
        <p role="alert">{t('obTouchNotReady')}</p>
        <div class="form-actions">
          <button type="button" class="primary" data-touch-try-again disabled={busy()} onClick={() => void create()}>{t('obTryAgain')}</button>
          <button type="button" class="quiet" data-touch-none disabled={busy()} onClick={() => setTouchAsk('none')}>{t('obMacHasNoTouchId')}</button>
        </div>
      </div>
    </Show>
    <Show when={step() === 'start' && !creating() && touchAsk() === 'none'}>
      <div data-touch-none-ask>
        <p role="alert">{t('obWithoutTouchId')}</p>
        <div class="form-actions">
          <button type="button" class="primary" data-touch-back disabled={busy()} onClick={() => setTouchAsk('not_ready')}>{t('obWithoutTouchIdBack')}</button>
          {/* It can stand where the button before stood: the second press of a double click never decides this. */}
          <button type="button" class="quiet" data-touch-go-on disabled={busy()} onClick={(e) => { if (e.detail <= 1) void create(true); }}>{t('obWithoutTouchIdGoOn')}</button>
        </div>
      </div>
    </Show>
    <Show when={step() === 'start' && !creating() && touchAsk() === null}>
      <Show when={sayBegunBefore()}><p role="note" data-setup-begun-before>{t('obSetupBegunBefore')}</p></Show>
      <p>{t('obCreateIdentityHint')}</p>
      <button type="button" class="primary" disabled={busy()} onClick={() => void create()}>{t('obCreateIdentity')}</button>
    </Show>
    {/* A restore needs no Touch ID: it stays on offer while that is asked about. */}
    <Show when={step() === 'start' && !creating() && touchAsk() !== 'none'}>
      <p class="hint">{t('obOwnerRestoreHint')}</p>
      <button class="quiet" data-owner-restore-open disabled={busy()} onClick={() => { setError(''); setStep('restore'); }}>
        {t('obRestoreIdentity')}</button>
    </Show>
    <Show when={step() === 'restore'}>
      <form onSubmit={restore}>
        <label for="owner-restore-phrase">{t('obRecoveryLabel')}</label>
        <input id="owner-restore-phrase" type="password" autocomplete="off" autocapitalize="none" spellcheck={false}
          disabled={busy()} value={restoreWords()} onInput={e => setRestoreWords(e.currentTarget.value)} />
        <ScreenSeen />
        <p class="hint">{t('obOwnerRestoreNote')}</p>
        <p class="hint" data-phrase-brings-back>{t('obPhraseBringsBack')}</p>
        <p class="hint" data-never-restore-folder>{t('obNeverRestoreFolderNote')}</p>
        <button type="submit" class="quiet" data-owner-restore-submit disabled={busy()}>
          {busy() ? t('obRestoring') : t('obRestore')}</button>
        <button type="button" class="quiet" disabled={busy()} onClick={() => { clear(); setError(''); setStep('start'); }}>
          {t('obCancel')}</button>
      </form>
    </Show>
    <Show when={step() === 'phrase' && !creating() ? wordsCover.cover() : null}>{why =>
      <><WordsCovered page why={why()} count={phrase().split(/\s+/).filter(Boolean).length} busy={busy()} onShow={wordsCover.show} />{timeLeft()}</>}</Show>
    <Show when={step() === 'phrase' && !creating() && wordsCover.cover() === null}>
      {/* "24 ord" once beside the word the app uses: the count is this phrase's own. */}
      {head(t('obWriteRecoveryWords', phrase().split(/\s+/).filter(Boolean).length), t('obRecoveryShownOnce'))}
      {/* In two columns, read downwards; the numbers are the ones the next page asks for. */}
      <ol class="recovery-phrase" classList={{ long: phrase().split(/\s+/).length > 12 }} role="list" style={{ '--rows': Math.ceil(phrase().split(/\s+/).length / 2) }}>
        <For each={phrase().split(/\s+/).filter(Boolean)}>{(word, i) => <li><span class="nr">{i() + 1}.</span> {word}</li>}</For>
      </ol>
      <p data-phrase-brings-back>{t('obPhraseBringsBack')}</p>
      <p class="hint" data-never-restore-folder>{t('obNeverRestoreFolderNote')}</p>
      {timeLeft()}
      <button type="button" class="primary" data-words-written disabled={busy()} onClick={e => { if (e.detail > 1) return; clearSecrets(); setStep('backup'); }}>{t('obWroteItDown')}</button>
    </Show>
    <Show when={step() === 'backup'}>
      {head(t('obCheckWords'), t('obEnterThreeOrdered'))}
      <ScreenSeen />
      <div class="word-fields">
        <For each={indices()}>{(index, i) => <div>
          <label for={`backup-${i()}`}>{t('obBackupWord', index + 1)}</label>
          {/* Visible on purpose: the owner checks the words they typed. The full phrase is already cleared. */}
          <input id={`backup-${i()}`} data-backup-word type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck={false}
            value={words[i()]} aria-invalid={wordErrors()[i()] ? 'true' : undefined} aria-describedby={wordErrors()[i()] ? `backup-${i()}-error` : undefined}
            onKeyDown={e => nextWord(e, i())}
            onInput={e => { words[i()] = e.currentTarget.value; if (wordErrors()[i()]) setWordErrors(old => ({ ...old, [i()]: undefined })); }} disabled={busy()} />
          <Show when={wordErrors()[i()]}>
            {why => <p class="err-note" role="alert" id={`backup-${i()}-error`}>{t(why() === 'missing' ? 'obWordMissing' : 'obWordMisspelt', index + 1)}</p>}
          </Show>
        </div>}</For>
      </div>
      <Show when={mismatch()}><p class="err-note" role="alert" data-words-mismatch>{t('obWordsNotMatching')}</p></Show>
      {/* Only while the box still holds this phrase and nothing is set up: Cancel then drops it, and a new start makes new words. */}
      <Show when={refusals() >= 2}><p data-paper-wrong>{t('obPaperWrong', t('obCancelSetup'))}</p></Show>
      <Show when={showTrustDisclosure()} fallback={<p data-custody-sentence>{t('obLocalTrustShort')}</p>}>
        <LocalTrustDisclosure data-gate="g6-local-trust-in-setup">
          <p>{t('obLocalTrustInSetup')}</p>
        </LocalTrustDisclosure>
      </Show>
      {timeLeft()}
      <Show when={touchId()} fallback={confirmButton('obConfirmBackup')}>
        {/* What the sheet is for, in this app's words: macOS shows its own, in the Mac's language. One button, and no way past it here: on a Mac set up with Touch ID the host always asks. */}
        <div data-touch-id-offer>
          <p class="hint" data-backup-sheet-text>{t('obBackupTouchIdAsks')}</p>
          {confirmButton('obConfirmBackupTouchId')}
        </div>
      </Show>
    </Show>
    <Show when={step() === 'uncertain'}>
      {head(t('obSetUpMacTitle'))}
      <Show when={!lapsed()}><Show when={!finishing()} fallback={<SetupWaitLine line={waitingLine()} />}>
        <p>{t('obLocalSetupUncertain')}</p>
        <button type="button" class="primary" disabled={busy()} onClick={() => run(async () => {
          props.onFinishing?.();
          setFinishing(true); startWaiting();
          try { await api.reconcile(); } catch (e) { props.onFinishFailed?.(); throw e; }
          finally { if (alive) { setFinishing(false); stopWaiting(); } }
          clearSetupBegun();
          if (alive) { disarmExpiry(); setStep('done'); props.onComplete(); }
        })}>{t('obCheckNodeContinue')}</button>
      </Show></Show>
    </Show>
    <Show when={step() !== 'start' && step() !== 'restore' && step() !== 'done' && !finishing()}>
      {/* It can stand where the button of the page before stood: the second press of a double click never throws the phrase away. */}
      <Show when={cancelAsked()} fallback={<button type="button" class="quiet" data-cancel-setup disabled={busy()} onKeyDown={noRepeat} onClick={e => {
        if (e.detail > 1) return;
        if (['phrase', 'backup'].includes(step())) askCancel(true); else void cancel();
      }}>{t('obCancelSetup')}</button>}>
        <div data-cancel-ask>
          <p role="alert">{t('obCancelSetupAsk')}</p>
          <div class="form-actions">
            <button type="button" class="soft" data-cancel-keep disabled={busy()} onKeyDown={noRepeat} onClick={() => askCancel(false)}>{t('obCancelSetupKeep')}</button>
            <button type="button" class="quiet" data-cancel-yes disabled={busy()} onKeyDown={noRepeat} onClick={e => { if (e.detail <= 1) void cancel(); }}>{t('obCancelSetupYes')}</button>
          </div>
        </div>
      </Show>
    </Show>
    <Show when={whole() && ['phrase', 'backup'].includes(step())}>{notes()}</Show>
    <Show when={step() === 'done'}>{head(t('obSetUpMacTitle'))}<p>{t('obIdentitySaved')}</p></Show>
    <Show when={step() !== 'backup' && error()}><p class="err-note" role="alert">{error()}</p></Show>
  </section>;
}
