import { language, systemLanguage, t } from '../i18n';
import { batch, createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, untrack } from 'solid-js';

import { appPlatform, type AppPlatform } from '../platform';
import type { DeviceView } from '../control/types';
import type { RemoteImportView, RemotePreviewView } from '../control/source';
import { usePairingActivity } from '../pairingActivity';
import type { JoinView } from './AddDevice';
import { normalizePairingLink, onboardingDiagnostic, scanProblem, type ConnectionError, type NodeStatus, type PairingView } from './pairing';
import { PrimaryAction } from './PrimaryAction';
import { DelayedSpinner } from '../control/DelayedSpinner';
import { phoneCopy } from './phoneCopy';
import './phoneOnboarding.css';


export type PhoneOnboardingProps = {
  status: () => NodeStatus; pairing: () => PairingView; device: () => DeviceView | null;
  platform?: AppPlatform; locale?: string; scan?: () => Promise<string>; cancelScan?: () => Promise<void>;
  preview: (link: string) => Promise<RemotePreviewView>;
  /** `compared` is the short code the person compared first, if they did. On a switch, `wanted` turns false
   * when the person cancelled, or waited too long, before the answer came. */
  connect: (link: string, compared?: string | null, wanted?: () => boolean) => Promise<RemoteImportView>;
  retry: () => Promise<unknown>; forget: () => Promise<unknown>;
  /** No secret input: this must use an owner-approved second-device contract. */
  beginJoin: () => Promise<JoinView>;
  join: (input: { action: 'status' | 'poll' | 'cancel' }) => Promise<JoinView>;
  openSettings: () => Promise<void>; openTailscale: () => Promise<void>;
  /** A link opened outside this page. `reviewed`: the person already chose it, so it needs no other tap. */
  incoming?: { link: string; reviewed?: boolean } | null; onConsumeLink?: () => void; onDone: () => void;
  /** This phone still uses another box: nothing here may touch it, and one question comes before a switch. */
  replacing?: () => boolean;
  /** The new box is in use but not confirmed: `keepOld` goes back to the one before. */
  switched?: () => boolean;
  keepOld?: () => Promise<{ kept: boolean }>;
  /** What the host says of the switch, and the box's code it waits to have compared, here or in a first pairing. */
  hostSwitch?: () => NodeStatus['box_switch'];
  switchCode?: () => string | null | undefined;
  confirmBox?: (seen: string) => Promise<void>;
  /** Opened for a new pairing while no box is saved: nothing goes on by itself, and it can be left. */
  fresh?: () => boolean;
  /** A payment of the box in use has no final result yet. */
  openPayment?: () => boolean;
  /** This phone has a completed pairing: another link is a switch, asked about in its own flow. */
  savedBox?: () => boolean; onSwitchTo?: (link: string) => void;
  /** The box in use, by its label and short code: what a new one is compared with. */
  currentBox?: () => { name?: string | null; code: string | null };
  /** Leave without switching. */
  onKeepBox?: () => void;
};
type Screen = 'start' | 'scanner' | 'replace' | 'connecting' | 'words' | 'fingerprint' | 'done' | 'already' | 'error';
type Failure = ConnectionError['kind'] | 'camera' | 'mismatch' | 'approval_expired' | 'unsupported' | 'pairing_failed' | 'timeout' | 'stale' | 'refused' | 'biometry' | 'biometry_cancelled' | 'bad_link' | 'not_bitsov';
const kinds = new Set<Failure>(['unclaimed', 'local_network', 'unreachable', 'busy', 'expired', 'clock', 'used', 'tailscale', 'claim_mismatch', 'other', 'camera', 'mismatch', 'approval_expired', 'unsupported', 'pairing_failed', 'timeout', 'stale', 'refused', 'biometry', 'biometry_cancelled', 'bad_link', 'not_bitsov']);
const LOOPBACK = /^(127\.|localhost\b|\[::1\])/i;
/** Only a new link helps: an expired, used or malformed link, or a box that refused this app. */
const staleKinds = new Set<Failure>(['expired', 'used', 'stale', 'bad_link', 'refused']);
/**
 * The new code is on the computer next to the person, so these screens scan again first and keep
 * Paste as the second way. None of them forgets the saved box: only the person does, when asked.
 */
const rescanKinds = new Set<Failure>([...staleKinds, 'clock', 'approval_expired', 'not_bitsov']);
/** After these no retry can confirm the new box, so a switch ends at once and the old box is in use again. */
const endsSwitch = new Set<Failure>([...rescanKinds, 'mismatch', 'claim_mismatch', 'unsupported', 'pairing_failed']);
/** A phone clock that runs fast makes a fresh code look expired: these screens say so once. */
const clockKinds = new Set<Failure>([...staleKinds, 'approval_expired']);
/** Without any progress for this long, "Connecting" becomes a plain failure with one action. */
export const CONNECTING_TIMEOUT_MS = 30_000;
/**
 * The host's pairing outcome is free text; it only picks the copy, and never
 * drops anything. `refused` is the host's typed answer: the box said no to this
 * app's saved pairing (see `PairingView.refused`).
 */
function pairingFailure(reason: string | null, refused: boolean): { kind: Failure; detail: string } {
  const detail = (reason ?? '').replace(/bitsov:\/\/pair\/[^\s]+/g, '[redacted]');
  // The host's fixed copy for a spent or superseded one-time code (the box saw a code that did not match).
  if (/ticket expired, was already used|pairing link expired/i.test(detail)) return { kind: 'stale', detail };
  if (refused) return { kind: 'refused', detail };
  const transport = /unreachable|could not be reached|timed out|connection refused|transport failed/i.test(detail);
  return { kind: transport ? 'unreachable' : 'pairing_failed', detail };
}
function failure(error: unknown): { kind: Failure; detail: string } {
  // Some host refusals arrive as plain text (the link preview): a bad or spent link is never "check the connection".
  // An Error that carries a structured kind or code (the native scanner's, say) is handled below as before.
  if (typeof error === 'string' || (error instanceof Error && !('kind' in error) && !('code' in error))) {
    const text = (typeof error === 'string' ? error : error.message).replace(/bitsov:\/\/pair\/[^\s]+/g, '[redacted]');
    if (/ticket expired, was already used|pairing link expired/i.test(text)) return { kind: 'stale', detail: text };
    if (/invalid remote pairing link/i.test(text)) return { kind: 'bad_link', detail: text };
    return { kind: 'other', detail: text };
  }
  const outer = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  if (outer.code === 'enrollment_restart') return { kind: 'approval_expired', detail: '' };
  // The phone cannot use (or the person cancelled) Face ID, a fingerprint or a passcode: say that, not "can't connect".
  if (outer.code === 'device_biometry' || outer.code === 'device_unavailable') return { kind: 'biometry', detail: '' };
  if (outer.code === 'device_cancelled') return { kind: 'biometry_cancelled', detail: '' };
  const e = outer.connection_error && typeof outer.connection_error === 'object' ? outer.connection_error as Record<string, unknown> : outer;
  // Only structured, sanitized host diagnostics are accepted. Never echo scanner/clipboard errors.
  return { kind: kinds.has(e.kind as Failure) ? e.kind as Failure : 'other', detail: typeof e.detail === 'string' ? e.detail.replace(/bitsov:\/\/pair\/[^\s]+/g, '[redacted]') : '' };
}

export function PhoneOnboarding(props: PhoneOnboardingProps) {
  const c = () => phoneCopy[props.locale ? systemLanguage(props.locale) : language()];
  const replacing = () => props.replacing?.() === true;
  const switched = () => props.switched?.() === true;
  const [screen, setScreen] = createSignal<Screen>('start');
  const lineId = createUniqueId();
  const truthId = createUniqueId();
  let heading: HTMLHeadingElement | undefined;
  const [error, setError] = createSignal<{ kind: Failure; detail: string }>();
  const [busy, setBusy] = createSignal(false);
  const [cancellingScan, setCancellingScan] = createSignal(false);
  const [manualPaste, setManualPaste] = createSignal(false);
  let pasteInput: HTMLInputElement | undefined;
  const clearManualPaste = () => {
    if (pasteInput) pasteInput.value = '';
    setManualPaste(false);
  };
  const [toast, setToast] = createSignal('');
  const [preview, setPreview] = createSignal<RemotePreviewView>();
  const [waiting, setWaiting] = createSignal<Extract<JoinView, { state: 'waiting' }>>();
  const [options, setOptions] = createSignal(false);
  const [confirmForget, setConfirmForget] = createSignal(false);
  const forgetId = createUniqueId();
  let confirmBox: HTMLDivElement | undefined;
  let alive = true, generation = 0, joinGeneration = 0, joining = false, joinStarted = false;
  // Keep an uncommitted link only in memory until comparison or cancellation.
  let pendingLink = '', compared = false;
  // A link whose box could not be reached: its code is not used up, so "Try again" can send it again.
  let unusedLink = '';
  const unused = new Set<Failure>(['unreachable', 'tailscale', 'local_network', 'busy', 'biometry_cancelled']);
  // A connect was sent to the host in this attempt. From then on only the host knows which box is in use.
  let sent = false;
  const [asking, setAsking] = createSignal(false);
  const [inUse, setInUse] = createSignal<'old' | 'new' | 'unknown'>('old');
  const [wordsYes, setWordsYes] = createSignal(false);
  const fresh = () => props.fresh?.() === true;
  let resumeSaved = !untrack(() => replacing() || fresh());
  let resume: 'camera' | 'connection' | undefined;
  let previousHostError: ConnectionError | null | undefined;
  let previousPairingFailure: string | undefined;
  usePairingActivity(() => busy() || ['scanner', 'replace', 'connecting', 'words', 'fingerprint'].includes(screen()));
  onCleanup(() => { alive = false; generation++; pendingLink = ''; unusedLink = ''; if (pasteInput) pasteInput.value = ''; if (screen() === 'scanner') void props.cancelScan?.().catch(() => {}); });
  const fail = (e: unknown) => {
    joinGeneration++; setError(failure(e)); setScreen('error');
    if (switched() && endsSwitch.has(error()!.kind)) void retireAttempt();
  };
  const stale = () => staleKinds.has(error()?.kind as Failure);
  const rescanScreen = () => screen() === 'error' && rescanKinds.has(error()?.kind as Failure);
  // A link the host says cannot pair ends this attempt, so the one action (a new
  // link) can start the next. The saved box stays until a new link is reviewed
  // and saved, or the owner forgets it: no error, typed or not, drops it. The
  // host itself stops redialling after a refusal.
  let retiring: Promise<void> | undefined;
  // One token for what the person last started or stopped: a scan, a paste, a link, a
  // comparison, Cancel. Each start takes a new one and every Cancel does too, so whatever an
  // older start was still waiting on (the camera, the clipboard, an old attempt ending, the
  // preview) ends there and never resumes pairing after Cancel.
  let flow = 0;
  const newFlow = () => ++flow;
  const current = (mine: number) => alive && mine === flow;
  // The one test for "an attempt is still held": started here, showing words, or left pending
  // at the box (a timed-out comparison). Ending, cancelling and starting all use it, so a scan,
  // a paste, a link and Cancel cannot disagree on whether the old attempt needs ending.
  // While another box is still in use, what is pending belongs to it.
  const attemptHeld = () => !replacing() && (joinStarted || !!waiting() || props.device()?.state === 'pending');
  const retireAttempt = () => {
    if (retiring) return retiring;
    // Cleared only once assigned: the body can finish before this line returns.
    const done = endAttempt().finally(() => { if (retiring === done) retiring = undefined; });
    return retiring = done;
  };
  const endAttempt = async () => {
    // A bumped generation skips the in-flight connect's own cleanup, so clear its busy state here.
    generation++; setBusy(false); resumeSaved = false; pendingLink = ''; unusedLink = ''; compared = false; setWordsYes(false);
    if (switched() || (replacing() && sent)) {
      // The host takes the no first, withdraws what waits at the new box, and says which box is in use.
      setAsking(true);
      let answer: 'old' | 'new' | 'unknown' = 'unknown';
      try { const reply = await props.keepOld?.(); if (reply) answer = reply.kept ? 'old' : 'new'; } catch { /* Not known, and said so. */ }
      if (answer === 'old') sent = false;
      if (alive) batch(() => { setInUse(answer); setAsking(false); });
    } else try {
      if (attemptHeld()) await props.join({ action: 'cancel' });
    } catch { /* The message and its one action still stand. */ }
    joinStarted = false; setWaiting(undefined); setPreview(undefined);
  };
  const hostFail = (e: unknown) => { fail(e); if (stale()) void retireAttempt(); };
  // Retire an in-flight connect so its late result cannot leave the action disabled.
  const stopWaiting = () => { generation++; pendingLink = ''; setBusy(false); };
  const receive = (v: JoinView) => {
    if (v.state === 'waiting') { setWaiting(v); setScreen('words'); }
    if (v.state === 'done') { setWaiting(undefined); setScreen('done'); }
  };
  const progressJoin = async () => {
    if (replacing() || asking() || settled() || joining || busy() || !['connecting', 'words'].includes(screen()) || !props.status().ready || props.pairing().state !== 'paired') return;
    const d = props.device();
    if (!d) return;
    // On a switch the host itself asks for the comparison, when it is one of codes.
    if (d.delegation_supported === false && switched()) return;
    if (d.delegation_supported === false) { setScreen(compared ? 'done' : 'fingerprint'); return; }
    // Here the phone's own device key is unavailable, or support was not reported: neither is known
    // to be an old box, so the old-box line is not said.
    if (!d.available || !d.delegation_supported) { fail({ kind: 'other', detail: c().notReady }); return; }
    joining = true;
    const turn = generation, joinTurn = joinGeneration;
    try {
      const v = await props.join({ action: screen() === 'words' ? 'poll' : 'status' });
      if (!alive || turn !== generation || joinTurn !== joinGeneration) return;
      receive(v);
      if (v.state === 'idle' && (joinStarted || screen() === 'words')) { fail({ kind: 'approval_expired' }); return; }
      if (v.state === 'idle' && !joinStarted) {
        // Already paired by a compared or saved (not second-device) link: nothing to enrol, so it is done.
        if (v.second_device !== true && switched()) return;
        if (v.second_device !== true) { if (compared || !preview()) setScreen('done'); else fail({ kind: 'unsupported' }); return; }
        joinStarted = true;
        const next = await props.beginJoin();
        if (alive && turn === generation && joinTurn === joinGeneration) {
          if (next.state === 'idle') fail({ kind: 'other' }); else receive(next);
        }
      }
    } catch (e) { if (alive && turn === generation && joinTurn === joinGeneration) fail(e); }
    finally { joining = false; }
  };
  const connect = async (input: string, mine = newFlow()) => {
    if (!current(mine) || busy() || (!retiring && (waiting() || joinStarted)) || ['replace', 'words', 'fingerprint', 'connecting'].includes(screen())) return;
    let link: string;
    try { link = normalizePairingLink(input); } catch { setToast(input.trim() ? c().notLink : c().empty); return; }
    if (!replacing() && !switched() && props.savedBox?.() && props.onSwitchTo) { props.onSwitchTo(link); return; }
    // A new link starts only after the old attempt has ended, and only if nothing was pressed meanwhile.
    // One the box still holds as pending (no words here any more) is ended first.
    if (!retiring && (attemptHeld() || switched())) void retireAttempt();
    if (retiring) { await retiring; if (!current(mine) || busy()) return; }
    if (switched()) { whichBox(); return; }
    resumeSaved = false; pendingLink = ''; unusedLink = ''; compared = false;
    clearManualPaste();
    setBusy(true); setToast(''); setError(undefined); setOptions(false); setScreen('connecting');
    const turn = ++generation;
    joinStarted = false;
    try {
      let view: RemotePreviewView;
      // The preview only reads the link and dials nothing, so a generic refusal means the link itself is bad.
      try { view = await props.preview(link); } catch (e) { const f = failure(e); throw f.kind === 'other' ? { kind: 'bad_link', detail: f.detail } : e; }
      if (!current(mine) || turn !== generation) return;
      if (view.first_run) { fail({ kind: 'unclaimed' }); return; }
      setPreview(view);
      if (replacing()) { pendingLink = link; setScreen('replace'); return; }
      if (view.second_device !== true) {
        pendingLink = link;
        setScreen('fingerprint');
        return;
      }
      await props.connect(link);
    } catch (e) { if (alive && turn === generation) fail(e); }
    finally { link = ''; if (alive && turn === generation) { setBusy(false); void progressJoin(); } }
  };
  const confirmComparison = async () => {
    if (!alive || busy() || screen() !== 'fingerprint') return;
    if (asked()) {
      const turn = generation;
      setBusy(true);
      try { await props.confirmBox!(asked()!); compared = true; if (alive && turn === generation) setScreen('connecting'); }
      catch (e) { if (alive && turn === generation) fail(e); }
      finally { if (alive && turn === generation) setBusy(false); }
      return;
    }
    if (!pendingLink) { setScreen('done'); return; } // A previously saved legacy pairing.
    compared = true;
    await commit();
  };
  // The person said yes. A link with four words is compared after connecting; any other one before.
  const confirmReplace = async () => {
    if (!alive || busy() || screen() !== 'replace' || !pendingLink) return;
    if (preview()?.second_device !== true) { setScreen('fingerprint'); return; }
    await commit();
  };
  const commit = async () => {
    let link = pendingLink; pendingLink = '';
    const turn = generation, mine = newFlow(), code = compared ? preview()?.node_id_fingerprint ?? null : null;
    setBusy(true); setScreen('connecting');
    try {
      if (replacing()) { sent = true; await props.connect(link, code, () => current(mine) && turn === generation); }
      else await props.connect(link);
    } catch (e) {
      if (current(mine) && turn === generation) {
        // The host answered no: it never left the old box.
        if (replacing()) { sent = false; setInUse('old'); if (unused.has(failure(e).kind)) unusedLink = link; }
        fail(e);
      }
    }
    finally { link = ''; if (current(mine) && turn === generation) { setBusy(false); void progressJoin(); } }
  };
  const scan = async (mine = newFlow()) => {
    if (!current(mine) || busy() || !props.scan) return;
    clearManualPaste();
    setBusy(true); setOptions(false); setToast(''); setScreen('scanner');
    const turn = ++generation;
    try {
      const link = await props.scan();
      if (!current(mine) || turn !== generation) return;
      setBusy(false); setScreen('start');
      await connect(link, mine);
    } catch (e) {
      if (alive && turn === generation) {
        // Only the cause is read: the scanner's own words never reach the page.
        const why = scanProblem(e);
        if (why === 'camera' || why === 'not_bitsov') fail({ kind: why });
        else { setScreen('start'); setToast(why === 'cancelled' ? c().scanStopped : c().scanUnread); }
      }
    } finally { if (alive && turn === generation) setBusy(false); }
  };
  const paste = async () => {
    // A retiring attempt no longer blocks a new link: connect waits for it to end.
    // On a stale screen (a comparison that timed out, say) the old attempt may still be held:
    // the tap ends it, so the pasted link can start the next one.
    const fromStale = rescanScreen();
    if (!alive || busy() || (!retiring && !fromStale && (waiting() || joinStarted))) return;
    // Read in the tap itself (iOS allows the clipboard only inside the gesture), before any wait.
    let read: Promise<string>;
    try { read = navigator.clipboard.readText(); } catch (e) { read = Promise.reject(e); }
    read.catch(() => {}); // Answered below; a refusal is never left unhandled while the old attempt ends.
    const mine = newFlow();
    if (fromStale && !retiring && attemptHeld()) void retireAttempt();
    const turn = generation;
    setToast('');
    try {
      const link = await read;
      if (!current(mine) || turn !== generation) return;
      // Nothing came back (the paste prompt was dismissed): offer the field instead of a dead end.
      if (!link.trim()) { setManualPaste(true); setToast(''); return; }
      await connect(link, mine);
    }
    catch { if (current(mine) && turn === generation) { setManualPaste(true); setToast(''); } }
  };
  const run = async (action: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    try { await action(); } catch (e) { if (alive) fail(e); }
    finally { if (alive) setBusy(false); }
  };
  const savedBox = () => !replacing() && !switched() && (props.pairing().remote || !!props.status().node_id);
  const hasBox = () => screen() === 'already' || !replacing() && !switched() && (savedBox() || !!preview());
  const askForget = () => {
    // The question lives with the other box choices, so open them when Cancel asks it.
    clearManualPaste(); setOptions(true); setConfirmForget(true);
    // Bring the whole confirmation into view, inside the safe areas.
    queueMicrotask(() => confirmBox?.scrollIntoView?.({ block: 'nearest' }));
  };
  const reset = async () => {
    // The saved box is the one still in use: stopping forgets the new link only.
    if ((replacing() || switched()) && screen() !== 'already') { if (await stopSwitch()) { leave(); setToast(c().switchKept); } return; }
    newFlow();
    clearManualPaste();
    generation++; resumeSaved = false; pendingLink = ''; compared = false;
    if (attemptHeld()) await props.join({ action: 'cancel' });
    await props.forget();
    if (!alive) return;
    generation++; joinStarted = false; setWaiting(undefined); setPreview(undefined); setError(undefined); setScreen('start'); setOptions(false);
  };
  const retry = async () => {
    // A retry would dial the box still in use. The way on is the same link, or a new scan.
    if (replacing()) {
      if (!unusedLink) return rescan();
      pendingLink = unusedLink; unusedLink = ''; setError(undefined);
      return commit();
    }
    const mine = flow;
    await props.retry();
    if (current(mine)) {
      if (props.status().connection_error) fail(props.status().connection_error);
      else { setError(undefined); setScreen('connecting'); joinStarted = false; }
    }
  };
  // A new scan ends the old attempt but keeps the saved box: the new link replaces it only once it is saved.
  // A Scan again still ending the old attempt opens the scanner only if nothing else was pressed meanwhile.
  const rescan = async () => {
    const mine = newFlow();
    await retireAttempt();
    if (!current(mine)) return;
    clearManualPaste(); setToast(''); setError(undefined); setBusy(false);
    await scan(mine);
  };
  /** Say which box the host says is in use, when it is not the old one. */
  const whichBox = () => {
    if (inUse() === 'new') { setError(undefined); setScreen('already'); }
    else if (inUse() === 'unknown') setToast(c().switchUnknown);
  };
  /** The person's no to the new box. True only when the host answers that the old one is in use. */
  const stopSwitch = async (): Promise<boolean> => {
    newFlow(); setToast('');
    await retireAttempt();
    if (!alive) return false;
    whichBox();
    return inUse() === 'old';
  };
  const wordsDiffer = async () => {
    if (switched()) { if (await stopSwitch()) fail({ kind: 'mismatch' }); return; }
    generation++;
    const answer = await props.join({ action: 'cancel' });
    setWaiting(undefined);
    // Approved before this no: the box has this phone.
    if (answer?.state === 'done') setScreen('already'); else fail({ kind: 'mismatch' });
  };
  const wordsMatch = async () => { await props.confirmBox!(waiting()!.words.join(' ')); setWordsYes(true); };
  // Leave a stale screen for the start, keeping the saved box.
  const leave = () => {
    newFlow();
    clearManualPaste(); setToast('');
    void retireAttempt();
    setError(undefined); setScreen('start');
  };
  const cancelFlow = () => {
    if (switched()) void run(reset);
    // Also while the new box is being reached: the host lets it go at once.
    else if (replacing() && sent) void stopSwitch().then(old => { if (old) { leave(); props.onKeepBox?.(); } });
    else { const start = screen() === 'start'; leave(); if (replacing() || (fresh() && start)) props.onKeepBox?.(); }
  };
  const cancelScanner = () => {
    if (cancellingScan()) return;
    setCancellingScan(true);
    newFlow();
    const turn = ++generation;
    void (async () => {
      try { await props.cancelScan?.(); } catch { /* Native diagnostics stay private. */ }
      finally { if (alive && turn === generation) { setCancellingScan(false); setBusy(false); setScreen('start'); setToast(c().scanStopped); } }
    })();
  };
  const recover = async () => {
    const kind = error()?.kind;
    if (kind === 'biometry') {
      resume = 'connection'; await props.openSettings();
    } else if (kind === 'camera' || kind === 'local_network') {
      resume = kind === 'camera' ? 'camera' : 'connection';
      await props.openSettings();
    } else if (kind === 'tailscale') {
      resume = 'connection'; await props.openTailscale();
    } else if (rescanKinds.has(kind as Failure) || kind === 'unclaimed') {
      await rescan();
    // A box that is too old cannot be helped by a new scan: back to the start, nothing scanned.
    } else if (['mismatch', 'claim_mismatch', 'unsupported'].includes(kind ?? '')) await reset();
    else await retry();
  };
  /** The code the host waits to have compared here. */
  const asked = () => props.switchCode?.() || null;
  /** The host has confirmed the new box. Whatever this page showed last, that is what is so now. */
  const settled = () => switched() && (props.hostSwitch?.() ?? null) === null && props.status().ready;
  createEffect(() => {
    if (!settled() || asking() || !['connecting', 'words', 'fingerprint', 'error'].includes(screen())) return;
    batch(() => { setWaiting(undefined); setError(undefined); setToast(''); setScreen('done'); });
  });
  const comparing = () => asked() ?? preview()?.node_id_fingerprint ?? (replacing() || switched() ? null : props.status().node_id);
  // The new box gave access without four words, or says it is locked: its code is compared here first.
  createEffect(() => {
    if (!asked() || replacing() || asking() || busy() || !['connecting', 'words', 'error', switched() ? '' : 'start'].includes(screen())) return;
    batch(() => { setWaiting(undefined); setError(undefined); setToast(''); setScreen('fingerprint'); });
  });
  createEffect(() => {
    // Until the switch, the status describes the box still in use, not this pairing.
    if (replacing()) { previousHostError = undefined; previousPairingFailure = undefined; return; }
    const e = props.status().connection_error;
    if (e && (e.kind !== previousHostError?.kind || e.detail !== previousHostError?.detail)) hostFail(e);
    previousHostError = e;
    if (resumeSaved && screen() === 'start' && props.pairing().remote && !e) { resumeSaved = false; setScreen('connecting'); }
    // A failed pairing ends the wait. React to a new outcome only, so a stale
    // failure cannot cut short the attempt that replaces it (the timeout covers that).
    const p = props.pairing();
    const pairingFailed = p.state === 'failed' ? `failed:${p.reason ?? ''}` : undefined;
    if (pairingFailed && pairingFailed !== previousPairingFailure && ['connecting', 'words'].includes(untrack(screen))) {
      stopWaiting(); hostFail(pairingFailure(p.reason, p.refused === true));
    }
    previousPairingFailure = pairingFailed;
    void progressJoin();
  });
  // No progress for CONNECTING_TIMEOUT_MS: stop waiting and say so plainly.
  // A locked box waits for a person, on another screen: that is not a box that does not answer.
  const locked = createMemo(() => props.status().locked === true);
  createEffect(on([screen, switched, locked], ([current]) => {
    if (current !== 'connecting' || locked()) return;
    const timer = window.setTimeout(() => {
      if (!alive || screen() !== 'connecting') return;
      stopWaiting(); fail({ kind: 'timeout', detail: '' });
      // Given up before the new box answered: a late answer must not get in.
      if (replacing()) void retireAttempt();
    }, CONNECTING_TIMEOUT_MS);
    onCleanup(() => window.clearTimeout(timer));
  }));
  // A page or another app can open a link at any moment, so it waits for a tap, and never ends what is under way.
  const useIncoming = async () => {
    const link = props.incoming?.link;
    if (!link) return;
    // The tap also ends what this page was in the middle of. A box that is already in use stays.
    if (screen() !== 'start') {
      if (replacing() || switched()) { if (!(await stopSwitch())) return; }
      else { newFlow(); await retireAttempt(); }
      if (!alive) return;
      leave();
    }
    props.onConsumeLink?.();
    await connect(link);
  };
  createEffect(() => {
    const incoming = props.incoming;
    if (incoming?.reviewed && !busy() && !waiting() && !joinStarted && screen() === 'start') void useIncoming();
  });
  onMount(() => {
    const timer = window.setInterval(() => {
      if (screen() === 'words' && waiting() && !waiting()!.approved && waiting()!.expires_at <= Date.now()/1000) fail({ kind: 'approval_expired' });
      else void progressJoin();
    }, 1500);
    const foreground = () => {
      if (document.visibilityState !== 'visible' || busy()) return;
      const action = resume; resume = undefined;
      if (action === 'camera') void scan();
      else if (action === 'connection' || ['connecting', 'words'].includes(screen())) void run(retry);
    };
    document.addEventListener('visibilitychange', foreground);
    onCleanup(() => { window.clearInterval(timer); document.removeEventListener('visibilitychange', foreground); });
  });
  const android = () => (props.platform ?? appPlatform()) === 'android';
  // The host's fixed English diagnostics, said in the reader's language.
  const hostDetail = (detail: string): string | undefined => ({
    'The remote node could not be reached.': c().unreachableLine,
    'The remote connection could not be established.': c().otherLine,
    'The remote connection is busy. Try again shortly.': c().busyLine,
  } as Record<string, string>)[detail];
  const errorCopy = () => {
    const t = c();
    switch (error()?.kind) {
      // The box cannot enrol this phone: an update problem, not an approval step.
      case 'unsupported': return [t.unsupportedTitle, t.unsupported, t.restart];
      case 'unclaimed': return [t.unclaimed, t.unclaimedLine, t.unclaimedAction];
      case 'local_network': return [t.localNetwork, (props.platform ?? appPlatform()) === 'android' ? t.nearbyLine : t.localNetworkLine, t.settings];
      case 'tailscale': return [t.unreachable, t.tailscaleLine, t.tailscale];
      case 'unreachable': return [t.unreachable, t.unreachableLine, t.retry];
      case 'approval_expired': return [t.approvalExpired, t.expiredLine, t.newQr];
      case 'expired': case 'used': case 'stale': return [t.stale, t.staleLine, t.scanAgain];
      case 'refused': return [t.refused, t.staleLine, t.scanAgain];
      case 'not_bitsov': return [t.notBoxCode, t.notBoxCodeLine, t.scanAgain];
      case 'bad_link': return [t.badLink, t.badLinkLine, t.scanAgain];
      // The host says only that the code's end is over a day past by this phone's clock: the clock is
      // wrong, or the code really is that old. Both causes and both ways out are said; same action as before.
      case 'clock': return [t.clock, t.clockLine, t.scanAgain];
      case 'camera': return [t.camera, (props.platform ?? appPlatform()) === 'android' ? t.androidCameraLine : t.cameraLine, t.settings];
      case 'mismatch': return [replacing() ? t.switchKept : t.stopped, t.stoppedLine, t.restart];
      case 'claim_mismatch': return [t.claimMismatch, t.claimMismatchLine, t.restart];
      case 'busy': return [t.busy, t.busyLine, t.retry];
      case 'pairing_failed': return [t.pairFailed, t.pairFailedLine, t.retry];
      case 'biometry': return android() ? [t.androidBiometry, t.androidBiometryLine, t.settings] : [t.biometry, t.biometryLine, t.settings];
      case 'biometry_cancelled': return android() ? [t.androidBiometryCancelled, t.biometryCancelledLine, t.retry] : [t.biometryCancelled, t.biometryCancelledLine, t.retry];
      case 'timeout': return [t.timeout, t.timeoutLine, t.retry];
      default: return [t.other, t.otherLine, t.retry];
    }
  };
  const sameBox = () => { const now = props.currentBox?.().code; return !!now && now.toLowerCase() === preview()?.node_id_fingerprint?.toLowerCase(); };
  const face = () => {
    const t = c();
    switch (screen()) {
      case 'scanner': return [t.scanning, t.scanLine];
      case 'replace': return sameBox() ? [t.switchSame, t.switchSameLine] : [t.switchTitle, t.switchLine];
      case 'connecting': return [t.connecting, t.connectingLine];
      case 'words': return !switched() ? [t.words, t.wordsLine] : waiting()?.approved && !wordsYes() ? [t.wordsApproved, t.wordsApprovedLine] : wordsYes() ? [t.wordsYes, t.wordsYesLine] : [t.words, t.wordsHere];
      case 'already': return switched() ? [t.already, t.alreadyLine] : [t.alreadyAdded, t.alreadyAddedLine];
      case 'fingerprint': return asked() ? [t.codeAsk, t.codeAskLine] : [t.legacy, t.legacyLine];
      case 'done': return [t.done, t.doneLine];
      case 'error': return errorCopy();
      default: return [replacing() ? t.switchStart : t.start, t.startLine];
    }
  };
  // Focus is the sole announcement path for the face. Track error changes too:
  // another failure can change the recovery instruction without changing screen.
  const focusKey = createMemo(() => JSON.stringify([
    screen(), wordsYes(), !!waiting()?.approved, ...(screen() === 'error' ? [error()?.kind, error()?.detail, ...face().slice(0, 2)] : []),
  ]));
  let focusQueued = false;
  createEffect(on(focusKey, () => {
    // Several synchronous updates can settle on one face (including on mount).
    // Focus only after its text/description have rendered, and only once.
    if (focusQueued) return;
    focusQueued = true;
    queueMicrotask(() => {
      focusQueued = false;
      if (!alive || !heading?.isConnected) return;
      if (document.activeElement === heading) heading.blur();
      heading.focus();
    });
  }));
  /** A link opened outside this page: in view on every page of the flow, away from the main button. */
  const openedLink = () => <Show when={props.incoming && !props.incoming.reviewed}><div class="phone-opened" data-phone-incoming>
    <p class="phone-hint">{c().linkOpened}</p>
    <button type="button" class="phone-secondary" disabled={asking()} onClick={() => void useIncoming()}>{c().linkUse}</button>
  </div></Show>;
  return <main class="phone-onboarding" data-phone-onboarding={screen()} lang={c() === phoneCopy.da ? 'da' : 'en'}>
    <ol class="phone-progress" aria-label={c().progress}><For each={[c().stepScan, c().stepCompare, c().stepDone]}>{(label, i) => {
      const reached = () => i() === 0 || i() === 1 && ['words', 'fingerprint', 'done', 'already'].includes(screen()) || i() === 2 && ['done', 'already'].includes(screen());
      const current = () => reached() && (i() === 2 || !(i() === 0 ? ['words', 'fingerprint', 'done', 'already'] : ['done', 'already']).includes(screen()));
      return <li classList={{ filled: reached() }} aria-current={current() ? 'step' : undefined}><span class="phone-progress-bar" aria-hidden="true" /><span class="phone-progress-label">{label}</span></li>;
    }}</For></ol>
    <section data-phone-face>
      <h1 ref={heading} tabindex="-1" aria-describedby={screen() === 'done' ? `${lineId} ${truthId}` : lineId}>{face()[0]}</h1>
      <p id={lineId} class="phone-line">{face()[1]}</p>
      <Show when={screen() === 'words'}><ol class="phone-words" aria-label={c().words}><For each={waiting()?.words}>{word => <li data-pair-word>{word}</li>}</For></ol>
        <Show when={switched() && !wordsYes()}><PrimaryAction disabledReason={busy() ? c().working : undefined} onClick={() => void run(wordsMatch)}>{c().match}</PrimaryAction></Show>
        <button type="button" class="quiet" disabled={busy()} onClick={() => void run(wordsDiffer)}>{c().mismatch}</button>
      </Show>
      <Show when={screen() === 'replace'}>
        <Show when={!sameBox()}><dl class="phone-boxes" data-switch-boxes>
          <dt>{c().switchNow}</dt><dd><bdi>{props.currentBox?.().name}</bdi><code>{props.currentBox?.().code ?? '—'}</code></dd>
          <dt>{c().switchNew}</dt><dd><bdi>{preview()?.hosted_by}</bdi><code>{preview()?.node_id_fingerprint}</code></dd>
        </dl></Show>
        <Show when={!sameBox() && props.openPayment?.()}><p class="phone-line" data-switch-open-payment>{t('obSwitchOpenPayment')}</p></Show>
        <PrimaryAction disabledReason={busy() ? c().working : undefined} onClick={() => void confirmReplace()}>{sameBox() ? c().switchSameYes : c().switchYes}</PrimaryAction>
        <button type="button" class="phone-secondary" data-phone-keep disabled={busy()} onClick={cancelFlow}>{c().switchNo}</button>
      </Show>
      <Show when={screen() === 'fingerprint'}><code class="phone-fingerprint">{comparing()}</code>
        <PrimaryAction disabledReason={!comparing() || busy() ? c().working : undefined} onClick={() => void confirmComparison()}>{c().match}</PrimaryAction>
        <button type="button" class="quiet" disabled={busy()} onClick={() => void run(reset)}>{c().mismatch}</button>
      </Show>
      <Show when={screen() === 'start'}>{openedLink()}</Show>
      <Show when={screen() === 'start' || screen() === 'scanner'}><PrimaryAction disabledReason={busy() ? c().working : !props.scan ? c().unavailable : undefined} onClick={() => void scan()}>{c().scan}</PrimaryAction></Show>
      <Show when={screen() === 'connecting'}><p class="phone-waiting" role="status"><DelayedSpinner class="phone-spinner" decorative />{c().working}</p>
        {/* Connecting opens this app's protected pairing key; say why before iOS asks. */}
        <Show when={(props.platform ?? appPlatform()) === 'ios'}><p class="why" data-faceid-why>{c().faceIdWhy}</p></Show>
      </Show>
      {/* A fresh pairing can read only: sending, even free, needs spending approved at the box first. */}
      <Show when={screen() === 'done'}><p id={truthId} class="phone-line" data-phone-paired-truth>{c().pairedTruth}</p></Show>
      <Show when={screen() === 'done'}><PrimaryAction onClick={props.onDone}>{c().open}</PrimaryAction></Show>
      <Show when={screen() === 'already'}>
        <PrimaryAction disabledReason={busy() ? c().working : undefined} onClick={() => setScreen('done')}>{switched() ? c().alreadyUse : c().alreadyKeep}</PrimaryAction>
        <button type="button" class="phone-secondary" data-phone-already-forget disabled={busy()} onClick={askForget}>{c().forget}</button>
      </Show>
      <Show when={screen() === 'error'}><PrimaryAction disabledReason={busy() ? c().working : undefined} onClick={() => void run(recover)}>{errorCopy()[2]}</PrimaryAction></Show>
      {/* A timeout, a refused camera or a stale code still has a second way in: paste the link instead. */}
      <Show when={screen() === 'error' && (error()?.kind === 'timeout' || error()?.kind === 'camera' || rescanKinds.has(error()?.kind as Failure))}>
        <button type="button" class="phone-secondary" data-phone-paste disabled={busy()} onClick={() => void paste()}>{error()?.kind === 'camera' ? c().pasteInstead : c().pasteNew}</button>
      </Show>
      {/* One plain line on the stale screens only: a phone clock that runs fast expires every fresh code. */}
      <Show when={screen() === 'error' && clockKinds.has(error()?.kind as Failure)}><p class="phone-hint" data-phone-clock-hint>{c().clockHint}</p></Show>
      <Show when={screen() === 'error' && error()?.kind !== 'mismatch' && replacing() && !asking() && (!sent || inUse() === 'old')}><p class="phone-hint" data-phone-still-old>{c().switchStill}</p></Show>
      {/* Cancel is in plain view on every wait and stale screen, never folded away. */}
      <Show when={screen() === 'scanner'}><button type="button" class="quiet" data-phone-cancel disabled={cancellingScan()} onClick={cancelScanner}>{c().cancel}</button></Show>
      {/* Cancelling drops a saved box too, so it asks the same one question first. */}
      <Show when={!confirmForget() && ['connecting', 'words', 'fingerprint'].includes(screen())}><button type="button" class="quiet" data-phone-cancel disabled={asking() || (busy() && !replacing())} onClick={() => { if (replacing() || switched()) cancelFlow(); else if (savedBox()) askForget(); else void run(reset); }}>{c().cancel}</button></Show>
      <Show when={rescanScreen() || ((replacing() || switched()) && screen() === 'error')}><button type="button" class="quiet" data-phone-cancel disabled={busy()} onClick={cancelFlow}>{c().cancel}</button></Show>
      {/* Paste is the second first-class way in: one tap reads the clipboard (iOS asks to allow it). */}
      <Show when={screen() === 'start' || screen() === 'scanner'}>
        <button type="button" class="phone-secondary" data-phone-paste disabled={busy() || !!waiting() || joinStarted} onClick={() => void paste()}>{c().paste}</button>
      </Show>
      {/* WebKit freezes the page while its paste bubble is up, so the hint is said before the tap. */}
      <Show when={screen() === 'start' && !manualPaste()}><p class="phone-hint" data-phone-paste-hint>{c().pasteHint}</p></Show>
      {/* Someone who has only the phone app yet: say what a box is and where it comes from. The renderer opens no outside links. */}
      <Show when={!replacing()}><Show when={screen() === 'start'}><p class="phone-hint" data-phone-no-box>{c().noBox}</p></Show></Show>
      {/* Said next to the action that caused it, not at the foot of the page. */}
      <Show when={toast()}><p class="phone-toast" role="status">{toast()}</p></Show>
      <Show when={manualPaste() && (screen() === 'start' || screen() === 'error')}><form class="phone-manual" onSubmit={e => {
        e.preventDefault();
        const link = pasteInput?.value ?? '';
        if (pasteInput) pasteInput.value = '';
        void connect(link);
      }}>
        <label>{c().manualPaste}<input ref={pasteInput} aria-label={c().link} type="password" autocomplete="off" autocapitalize="none" spellcheck={false} /></label>
        <button type="submit" class="phone-secondary" disabled={busy()}>{c().useLink}</button>
      </form></Show>
      <Show when={(replacing() || fresh()) && screen() === 'start'}><button type="button" class="quiet" data-phone-cancel disabled={busy()} onClick={cancelFlow}>{c().cancel}</button></Show>
      <Show when={!['start', 'scanner', 'already'].includes(screen())}>{openedLink()}</Show>
    </section>
    {/* Someone helping her over the phone is the common way in: one tap from the screens where she
        needs it, not folded inside Other options. */}
    <Show when={['start', 'scanner', 'words', 'error'].includes(screen())}>
      <details class="phone-assisted" data-phone-assisted><summary>{c().assisted}</summary><p>{c().assistedLine}</p></details>
    </Show>
    <details class="phone-options" open={options()} onToggle={e => setOptions(e.currentTarget.open)}>
      <summary>{c().options}</summary>
      <details><summary>{c().help}</summary><p>{c().helpLine}</p></details>
      <details><summary>{c().details}</summary><dl>
        <dt>{c().fingerprint}</dt><dd>{preview()?.node_id_fingerprint ?? (replacing() ? null : props.status().node_id) ?? '—'}</dd>
        {/* A loopback proxy address (127.0.0.1:…) means nothing to a person; show only a real address. */}
        <Show when={preview()?.endpoint && !LOOPBACK.test(preview()!.endpoint)}><dt>{c().endpoint}</dt><dd>{preview()!.endpoint}</dd></Show>
        <dt>{c().hosted}</dt><dd>{preview()?.hosted_by ?? (replacing() ? null : props.pairing().hosted_by) ?? '—'}</dd>
      </dl><Show when={error()?.detail}><p>{hostDetail(error()!.detail) ?? onboardingDiagnostic(error()!.detail, c().helpLine)}</p></Show>
      </details>
      {/* Forgetting drops the saved box: one plain confirmation, never behind the help sections. */}
      {/* Only when there is a box to forget. Its own group, set apart from the help above it. */}
      <Show when={hasBox()}>
      <div class="phone-leave" data-phone-leave>
      <Show when={confirmForget()} fallback={
        <button type="button" data-phone-forget disabled={busy()} onClick={askForget}>{c().forget}</button>
      }>
        <div ref={confirmBox} class="phone-confirm" role="group" aria-labelledby={forgetId} data-phone-forget-confirm>
          <p id={forgetId}>{c().forgetConfirm}</p>
          {/* The safe choice is the strong one; forgetting is marked as the destructive one. */}
          <button type="button" class="phone-primary-plain" disabled={busy()} onClick={() => setConfirmForget(false)}>{c().keepBox}</button>
          <button type="button" class="phone-danger" disabled={busy()} onClick={() => { setConfirmForget(false); void run(reset); }}>{c().forgetYes}</button>
        </div>
      </Show>
      </div>
      </Show>
    </details>
  </main>;
}
