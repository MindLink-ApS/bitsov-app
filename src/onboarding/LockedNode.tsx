import { hostText } from '../control/hostCopy';
import { escapeQuietsRing } from '../control/escapeStack';
import { HelpLink } from '../control/HelpPage';
import { t } from '../i18n';
import { usePairingActivity } from '../pairingActivity';
import { createEffect, createSignal, createUniqueId, onMount, Show } from 'solid-js';
import { setUnlockRemembered, unlockRemembered } from './unlockMemory';
import { hideLockedHubTrust, HubTrustInfo, lockedHubTrustHidden } from '../control/HubTrust';
import { mainnetBuild } from '../control/testMoney';
import { appleBiometry, appPlatform, deviceWords, isMobilePlatform, type AppPlatform } from '../platform';
import { onboardingDiagnostic } from './pairing';
import { unlockProblem } from './unlockProblem';
import './lockedNode.css';

/** Prefer the runtime platform; retain the legacy mobile prop for Android callers. */
const platformFor = (props: { platform?: AppPlatform; mobile?: boolean }) =>
  props.platform ?? (isMobilePlatform() ? appPlatform() : props.mobile ? 'android' : 'desktop');
const wordsFor = (props: { platform?: AppPlatform; mobile?: boolean }) => deviceWords(platformFor(props));
const deviceLabel = (props: { platform?: AppPlatform; mobile?: boolean }) => wordsFor(props).device === 'phone' ? t('obPhone') : wordsFor(props).device;
const biometricLabel = (props: { platform?: AppPlatform; mobile?: boolean }) => {
  const platform = platformFor(props);
  if (!isMobilePlatform(platform)) return 'Touch ID';
  const apple = appleBiometry(platform);
  return apple === null ? t('obFingerprintOrFace') : apple === 'either' ? t('obFaceOrFinger') : apple;
};
/** The one sensor this device has, by its name. Null where it can be either: an iPad, an Android phone. */
const oneSensor = (props: { platform?: AppPlatform; mobile?: boolean }): 'Touch ID' | 'Face ID' | null => {
  const platform = platformFor(props);
  if (!isMobilePlatform(platform)) return 'Touch ID';
  const apple = appleBiometry(platform);
  return apple === 'Touch ID' || apple === 'Face ID' ? apple : null;
};

export function LockedNode(props: {
  onUnlock: () => Promise<void>;
  /** Available only when the host reports typed unlock support. */
  onUnlockWithPassword?: (password: string) => Promise<void>;
  hostError?: string | null;
  mobile?: boolean;
  /** Which device's words to use (Mac / iPhone / iPad / Android phone). */
  platform?: AppPlatform;
  typedUnlockSupported?: boolean;
  state?: 'ready' | 'no-password' | 'not-enrolled' | 'pending-approval';
  pending?: { fingerprint: string | null; owner_action: string | null } | null;
  onCancel?: () => Promise<void>;
  attemptsLeft?: number | null;
  /** False: this box has no hub, so nothing is said about one. */
  hub?: boolean;
  /** The box has been locked for a day or more, by the app's own count: said first, in so many words. */
  lockedADay?: boolean;
  /** The host holds a typed password the box took: the box is opening, however this page's own call ended. */
  accepted?: boolean;
  /** Connect again to a box that took the unlock and has not come back by itself. */
  onReconnect?: () => Promise<void>;
}) {
  let hubRow!: HTMLDetailsElement;
  let field: HTMLInputElement | undefined;
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [typing, setTyping] = createSignal(false);
  const [password, setPassword] = createSignal('');
  // Typed password first until this device has a password remembered behind
  // Touch ID: offering Touch ID before that only ends in "no password saved".
  const [remembered, setRemembered] = createSignal(unlockRemembered());
  createEffect(() => {
    if (props.state === 'no-password') {
      setUnlockRemembered(false);
      setRemembered(false);
      setTyping(true);
    }
    if (props.state === 'not-enrolled' || props.state === 'pending-approval') {
      setTyping(false);
      setPassword('');
    }
  });
  usePairingActivity(() => busy() || typing());
  const canType = () => !!props.typedUnlockSupported && !!props.onUnlockWithPassword;
  const typedFirst = () => canType() && !remembered();
  // Which unlock the last failure came from: the typed password, or the one saved on this device.
  const [saved, setSaved] = createSignal(false);
  const said = () => error() || props.hostError || null;
  /** The host's known sentences, as the one thing to do next; the rest is not guessed. */
  const problem = () => {
    const message = said();
    return message ? unlockProblem(message, { saved: saved() && !!error(), canType: canType(), accepted: !!props.accepted, device: deviceLabel(props), biometric: biometricLabel(props) }) : null;
  };
  // The box took the unlock and is coming back: nothing more to type, and nothing failed.
  const starting = () => !waiting() && (!!props.accepted || problem()?.kind === 'starting');
  // Once the host says nothing is saved here, the saved path is not offered again.
  const nothingSaved = () => props.state === 'no-password';
  const displayedError = () => {
    const known = problem();
    if (known) return known.text;
    const message = said();
    return message ? onboardingDiagnostic(message, t('obLockedOwnerHelp')) : message;
  };
  const reconnect = async () => {
    if (busy() || !props.onReconnect) return;
    setBusy(true);
    try { await props.onReconnect(); setError(null); }
    catch { /* the status read says what the box answers */ }
    finally { setBusy(false); }
  };
  createEffect(() => { if (typedFirst() && props.state !== 'not-enrolled' && props.state !== 'pending-approval') setTyping(true); });
  const unlock = async () => {
    if (busy()) return;
    setBusy(true); setError(null); setSaved(true);
    const triesBefore = props.attemptsLeft;
    try {
      await props.onUnlock();
      // A biometric unlock that worked used a remembered password.
      setUnlockRemembered(true);
    }
    catch (e) {
      // The box counted a try: what this device had saved did not open it. It no longer counts as
      // remembered, so the typed unlock that follows asks again. A cancelled prompt costs no try and changes nothing.
      if (triesBefore != null && props.attemptsLeft != null && props.attemptsLeft < triesBefore) { setUnlockRemembered(false); setRemembered(false); }
      setError(typeof e === 'string' ? e : t('obUnlockFailed', isMobilePlatform(platformFor(props)) ? t('obBiometricsAre') : t('obTouchIdIs')));
      if (canType()) setTyping(true);
    }
    finally { setBusy(false); }
  };
  const unlockTyped = async (event: Event) => {
    event.preventDefault();
    if (busy() || !props.onUnlockWithPassword) return;
    // Read once and clear: the password stays in this component only for the call.
    const value = password();
    setPassword('');
    if (!value) { setError(t('obTypeNodePassword')); field?.focus(); return; }
    setBusy(true); setError(null); setSaved(false);
    try { await props.onUnlockWithPassword(value); }
    catch (e) { setError(typeof e === 'string' ? e : t('obUnlockPasswordFailed')); }
    // The field was emptied and switched off for the call: the next try starts in it, without a click.
    finally { setBusy(false); queueMicrotask(() => field?.isConnected && field.focus()); }
  };
  const unlockWith = () => busy() ? t('obUnlocking') : t('obUnlockWith', biometricLabel(props));
  /** What went wrong sits right by the field or button it is about. */
  const Problem = () => <Show when={!starting()}>
    <Show when={displayedError()}><p class="locked-error" role="alert">{displayedError()}</p></Show>
    <Show when={error() && props.attemptsLeft != null}>
      <p class="locked-error" data-unlock-attempts>{t('obAttemptsLeft', props.attemptsLeft!)}</p>
    </Show>
  </Show>;
  const waiting = () => props.state === 'not-enrolled' || props.state === 'pending-approval';
  // The warning's one button does what this page's own unlock does: the password field where one is typed, else the device's check.
  const unlockFromWarning = () => {
    // The field is only there where a password can be typed. Elsewhere the press is the device's own check, every time.
    if (canType() && (typedFirst() || typing())) { setError(null); setTyping(true); queueMicrotask(() => field?.focus()); }
    else void unlock();
  };
  return <div class="locked-node"><div class="locked-column">
    <Show when={props.lockedADay}>
      <section class="panel" role="alert" data-box-locked-day>
        <p>{t('obBoxLockedDay')}</p>
        <Show when={!waiting()}>
          <button type="button" class="primary" data-box-locked-unlock disabled={busy()} onClick={unlockFromWarning}>{t('obBoxLockedUnlock')}</button>
        </Show>
      </section>
    </Show>
    <section class="panel" data-node-locked data-unlock-state={props.state || 'ready'} aria-live="polite">
      <Show when={!starting()} fallback={<>
        {/* One calm line while the box comes back, and one way on if it does not. */}
        <h2 class="locked-starting" role="status" data-unlock-starting><span class="spinner small" aria-hidden="true" />{t('obUnlockStarting')}</h2>
        <Show when={props.onReconnect}>
          <button type="button" class="link" data-unlock-reconnect disabled={busy()} onClick={() => void reconnect()}>{t('obTryAgain')}</button>
        </Show>
      </>}>
      <span class="target-badge honest" data-locked-badge>{t('obNodeLocked')}</span>
      <h2>{props.state === 'not-enrolled' ? t('obNotOwnerYet', deviceLabel(props)) : t('obLockedAfterRestart')}</h2>
      <Show when={props.state === 'pending-approval' && props.pending}>
        {(pending) => <PendingApproval pending={pending()} mobile={props.mobile} platform={props.platform} onCancel={props.onCancel} />}
      </Show>
      <Show when={props.state === 'not-enrolled'}>
        {/* What to do, once. Why, and what comes after, wait behind the row. */}
        <p data-not-owner-next>{t('obLockedOwnerHelp')}<HelpLink /></p>
        <details class="sheet-row" data-not-owner-why>
          <summary>{t('obWhatDoesThisMean')}</summary>
          <p>{t('obLockedOwnerExplanation')}</p>
          <p>{t('obOnceUnlockedSettings')}{' '}{isMobilePlatform(platformFor(props)) ? t('obSetupBiometrics') : t('obSetupTouchId')}{t('obFinishAtBox')}<HelpLink /></p>
        </details>
      </Show>
      <Show when={!waiting()}>
        <Show when={!typedFirst()}>
          <button type="button" classList={{ primary: !typing() }} disabled={busy()} onClick={() => void unlock()}>{unlockWith()}</button>
        </Show>
        <Show when={canType()}>
          <Show
            when={typing()}
            fallback={<><Problem /><button type="button" class="link" data-unlock-type-open disabled={busy()} onClick={() => { setError(null); setTyping(true); }}>{t('obTypePasswordInstead')}</button></>}
          >
            <form data-unlock-typed onSubmit={(event) => void unlockTyped(event)}>
              <label for="node-unlock-password">{t('obNodePassword')}</label>
              <input
                ref={field}
                id="node-unlock-password"
                aria-describedby="node-unlock-which"
                type="password"
                autocomplete="off"
                autocapitalize="none"
                autocorrect="off"
                spellcheck={false}
                enterkeyhint="go"
                disabled={busy()}
                value={password()}
                onInput={(e) => setPassword(e.currentTarget.value)}
              />
              {/* Which password: the box's own. People try the computer's, the setup code and the recovery phrase. */}
              <p class="hint" id="node-unlock-which" data-unlock-which>{t('obUnlockWhich', deviceLabel(props))}</p>
              <Problem />
              <button type="submit" class="primary" disabled={busy()}>{busy() ? t('obUnlocking') : t('obUnlockPassword')}</button>
              {/* An open form holds back the review of a pairing link that arrives meanwhile, so there is a way out
                  of it. Where typing is the way in, the form is the screen and comes back by itself: there the
                  way out shows once something is typed, and an untouched form has no button that does nothing. */}
              <Show when={!typedFirst() || password().length > 0}>
                <button type="button" class="link" data-unlock-type-close disabled={busy()} onClick={() => { setPassword(''); setTyping(false); setError(null); }}>{t('obCancel')}</button>
              </Show>
            </form>
          </Show>
        </Show>
        <Show when={typedFirst() && !nothingSaved()}>
          <p class="hint unlock-saved" data-unlock-saved-path>
            {t('obRememberedBefore', deviceLabel(props))}{' '}
            <button type="button" class="link" disabled={busy()} onClick={() => void unlock()}>{unlockWith()}</button>
          </p>
        </Show>
      </Show>
      <Show when={waiting() || !canType()}><Problem /></Show>
      {/* The warning above says the same thing once a day has passed: one fact, said once. */}
      <Show when={!props.lockedADay}><p class="hint" data-locked-unwatched>{t('obLockedPaymentsFail')}</p></Show>
      <Show when={!waiting()}>
        <details class="sheet-row" data-locked-why>
          <summary>{t('obWhatDoesThisMean')}</summary>
          <p>{t('obNodeRestarted')}</p>
          <Show when={canType()}>
            <p>{t('obPasswordMemory', deviceLabel(props), biometricLabel(props))}</p>
            <p data-unlock-not-these>{t('obUnlockNotThese')}</p>
          </Show>
        </details>
      </Show>
      </Show>
    </section>
    {/* One closed row: whoever wants to know who carries the payments opens it. Hiding it closes the row.
        The hub is the starter provider of a test-network build: a build for real bitcoin names none, and a box that says it has no hub shows none. */}
    <Show when={!mainnetBuild() && props.hub !== false}>
    <details ref={hubRow} class="sheet-row locked-hub" data-locked-hub hidden={starting()} onToggle={(event) => {
      const row = event.currentTarget;
      if (row.open && !row.querySelector('[data-hub-trust]')) row.querySelector<HTMLButtonElement>('[data-hub-trust-toggle]')?.click();
    }}>
      <summary>{t('hubTitle')}</summary>
      <HubTrustInfo level={2} initiallyOpen={!lockedHubTrustHidden()} onHide={() => { hideLockedHubTrust(); hubRow.open = false; }} />
    </details>
    </Show>
  </div></div>;
}

/**
 * After a typed-password unlock the node accepted. The host already
 * holds that password; the renderer only answers yes or no. Rendered outside
 * LockedNode, which unmounts as soon as the node reports unlocked.
 *
 * The host takes a typed password, and so makes this offer, only on a Mac and
 * on an Android phone. The iPhone and iPad words below are ready and tested by
 * platform prop, but no iPhone or iPad shows this until the host offers it there.
 */
export function RememberUnlock(props: {
  mobile?: boolean;
  /** Which device's words to use (Mac / iPhone / iPad / Android phone). */
  platform?: AppPlatform;
  onChoose: (remember: boolean) => Promise<void>;
  onDone: () => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [saved, setSaved] = createSignal(false);
  const choose = async (remember: boolean) => {
    if (busy()) return;
    setBusy(true); setError(null);
    try {
      await props.onChoose(remember);
      if (remember) { setUnlockRemembered(true); setSaved(true); }
      else props.onDone();
    } catch (e) {
      setError(typeof e === 'string' ? hostText(e) : t('obPasswordNotSaved'));
    } finally { setBusy(false); }
  };
  const heading = createUniqueId();
  const title = () => appleBiometry(platformFor(props)) === 'either' ? t('obRememberTitleIpad') : t('obRememberTitle', biometricLabel(props));
  let card!: HTMLElement;
  // Read out and reachable by keyboard at once. No trap: a call that rings meanwhile shows above this and can be answered.
  onMount(() => card.focus({ preventScroll: true }));
  // One Escape does one thing. A ringtone that sounds goes quiet and this stays: the host has
  // already used up the offer, so "Not now" by a press meant for the ring could not be taken back.
  // A key held down is one press, and so is a second one within a moment of the ringtone stopping.
  // With no ringtone sounding or just stopped, a new press of Escape means "Not now".
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    if (event.repeat || escapeQuietsRing()) return;
    if (saved()) props.onDone(); else void choose(false);
  };
  return <div class="remember-scrim" data-remember-unlock>
    <section ref={card} class="remember-card" role="dialog" aria-labelledby={heading} aria-live="polite" tabindex="-1" onKeyDown={onKeyDown}>
      <Show
        when={!saved()}
        fallback={<>
          <p id={heading} data-remember-saved>{t('obPasswordSaved', deviceLabel(props), biometricLabel(props))}</p>
          <button type="button" class="primary" onClick={() => props.onDone()}>{t('obClose')}</button>
        </>}
      >
        <header>
          <h2 id={heading}>{title()}</h2>
          <button type="button" class="remember-close" data-remember-close aria-label={t('obClose')} disabled={busy()} onClick={() => void choose(false)}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19" /></svg>
          </button>
        </header>
        <p class="remember-line">{t('obRememberLine', deviceLabel(props), biometricLabel(props))}</p>
        <Show when={error()}><p class="locked-error" role="alert">{error()}</p></Show>
        <button type="button" class="primary" data-remember-yes disabled={busy()} onClick={() => void choose(true)}>{busy() ? t('obSaving') : t('obRememberUse', biometricLabel(props))}</button>
        <button type="button" class="remember-no" data-remember-no disabled={busy()} onClick={() => void choose(false)}>{t('obNotNow')}</button>
        <details class="sheet-row">
          <summary>{t('obWhatDoesThisMean')}</summary>
          {/* A sensor the device does not have is never named: a Mac has no face sensor.
              A changed sensor ends this device's approval key with the saved password, and the box asks for
              that key before it reads a typed password: typing it again here is not a way back. */}
          <p>{oneSensor(props) ? t('obRememberStopsSensor', deviceLabel(props), oneSensor(props)!) : t('obRememberStops', deviceLabel(props))}</p>
        </details>
      </Show>
    </section>
  </div>;
}

/** Requesting device only. Approval remains at the box or an enrolled owner device. */
export function PendingApproval(props: {
  pending: { fingerprint: string | null; owner_action: string | null };
  mobile?: boolean;
  /** Which device's words to use (Mac / iPhone / iPad / Android phone). */
  platform?: AppPlatform;
  onCancel?: () => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const cancel = async () => {
    if (busy() || !props.onCancel) return;
    setBusy(true); setError(null);
    try { await props.onCancel(); }
    catch { setError(t('obCancelRequestFailed')); }
    finally { setBusy(false); }
  };
  return <div class="approval" data-device="pending" data-pending-approval>
    <p>{t('obCompareFingerprint', deviceLabel(props))} <code data-device-fingerprint>{props.pending.fingerprint}</code></p>
    <p><strong>{t('obAtBox')}</strong>{' '}{t('obBoxApprovalHelp')}<HelpLink /></p>
    <p><strong>{t('obAnotherOwnerDevice')}</strong>{t('obAnotherOwnerInstructions')}</p>
    <button type="button" class="link" data-device-cancel disabled={busy() || !props.onCancel} onClick={() => void cancel()}>{t('obCancel')}</button>
    <Show when={error()}><p role="alert">{error()}</p></Show>
  </div>;
}
