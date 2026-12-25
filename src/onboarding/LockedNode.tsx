import { hostText } from '../control/hostCopy';
import { HelpLink } from '../control/HelpPage';
import { t } from '../i18n';
import { usePairingActivity } from '../pairingActivity';
import { createEffect, createSignal, Show } from 'solid-js';
import { setUnlockRemembered, unlockRemembered } from './unlockMemory';
import { hideLockedHubTrust, HubTrustInfo, lockedHubTrustHidden } from '../control/HubTrust';
import { mainnetBuild } from '../control/testMoney';
import { appPlatform, deviceWords, isMobilePlatform, type AppPlatform } from '../platform';
import { onboardingDiagnostic } from './pairing';

/** Prefer the runtime platform; retain the legacy mobile prop for Android callers. */
const platformFor = (props: { platform?: AppPlatform; mobile?: boolean }) =>
  props.platform ?? (isMobilePlatform() ? appPlatform() : props.mobile ? 'android' : 'desktop');
const wordsFor = (props: { platform?: AppPlatform; mobile?: boolean }) => deviceWords(platformFor(props));
const deviceLabel = (props: { platform?: AppPlatform; mobile?: boolean }) => wordsFor(props).device === 'phone' ? t('obPhone') : wordsFor(props).device;
const biometricLabel = (props: { platform?: AppPlatform; mobile?: boolean }) => isMobilePlatform(platformFor(props)) ? t('obBiometrics') : 'Touch ID';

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
}) {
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
  const displayedError = () => {
    const message = error() || props.hostError;
    return message ? onboardingDiagnostic(message, t('obLockedOwnerHelp')) : message;
  };
  createEffect(() => { if (typedFirst() && props.state !== 'not-enrolled' && props.state !== 'pending-approval') setTyping(true); });
  const unlock = async () => {
    if (busy()) return;
    setBusy(true); setError(null);
    try {
      await props.onUnlock();
      // A biometric unlock that worked used a remembered password.
      setUnlockRemembered(true);
    }
    catch (e) {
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
    if (!value) { setError(t('obTypeNodePassword')); return; }
    setBusy(true); setError(null);
    try { await props.onUnlockWithPassword(value); }
    catch (e) { setError(typeof e === 'string' ? e : t('obUnlockPasswordFailed')); }
    finally { setBusy(false); }
  };
  // The warning's one button does what this page's own unlock does: the password field where one is typed, else the device's check.
  let passwordField: HTMLInputElement | undefined;
  const canUnlockHere = () => props.state !== 'not-enrolled' && props.state !== 'pending-approval';
  const unlockFromWarning = () => {
    // The field is only there where a password can be typed. Elsewhere the press is the device's own check, every time.
    if (canType() && (typedFirst() || typing())) { setError(null); setTyping(true); queueMicrotask(() => passwordField?.focus()); }
    else void unlock();
  };
  return <div class="locked-node">
    <Show when={props.lockedADay}>
      <section class="panel" role="alert" data-box-locked-day>
        <p>{t('obBoxLockedDay')}</p>
        <Show when={canUnlockHere()}>
          <button type="button" class="primary" data-box-locked-unlock disabled={busy()} onClick={unlockFromWarning}>{t('obBoxLockedUnlock')}</button>
        </Show>
      </section>
    </Show>
    <section class="panel" data-node-locked data-unlock-state={props.state || 'ready'} aria-live="polite">
      <span class="target-badge honest" data-locked-badge>{t('obNodeLocked')}</span>
      <h2>{t('obLockedAfterRestart')}</h2>
      <Show when={props.state === 'pending-approval' && props.pending}>
        {(pending) => <PendingApproval pending={pending()} mobile={props.mobile} platform={props.platform} onCancel={props.onCancel} />}
      </Show>
      <Show when={props.state === 'not-enrolled'}>
        <p>{t('obNotOwnerYet', deviceLabel(props))}</p>
        <p>{t('obLockedOwnerHelp')}<HelpLink /></p>
        <details>
          <summary>{t('obWhatDoesThisMean')}</summary>
          <p>{t('obLockedOwnerExplanation')}</p>
        </details>
        <p>{t('obOnceUnlockedSettings')}{' '}{isMobilePlatform(platformFor(props)) ? t('obSetupBiometrics') : t('obSetupTouchId')}{t('obFinishAtBox')}<HelpLink /></p>
        <button disabled>{isMobilePlatform(platformFor(props)) ? t('obSetupBiometrics') : t('obSetupTouchId')}</button>
        <p class="hint">{t('obSetupWhenUnlocked')}</p>
      </Show>
      <Show when={props.state !== 'not-enrolled' && props.state !== 'pending-approval'}>
      <p>{t('obNodeRestarted')}{' '}{typedFirst() ? t('obTypePasswordSeconds') : t('obTapUnlockSeconds')}</p>
      <Show when={!typedFirst()}>
        <button disabled={busy()} onClick={() => void unlock()}>{busy() ? t('obUnlocking') : isMobilePlatform(platformFor(props)) ? t('obUnlockBiometrics') : t('obUnlockTouchId')}</button>
      </Show>
      <Show when={canType()}>
        <Show
          when={typing()}
          fallback={<button class="link" data-unlock-type-open disabled={busy()} onClick={() => { setError(null); setTyping(true); }}>{t('obTypePasswordInstead')}</button>}
        >
          <form class="panel" data-unlock-typed onSubmit={(event) => void unlockTyped(event)}>
            <label for="node-unlock-password">{t('obNodePassword')}</label>
            <input
              ref={passwordField}
              id="node-unlock-password"
              type="password"
              autocomplete="off"
              autocapitalize="none"
              autocorrect="off"
              spellcheck={false}
              disabled={busy()}
              value={password()}
              onInput={(e) => setPassword(e.currentTarget.value)}
            />
            <p class="hint">{t('obPasswordMemory', deviceLabel(props), biometricLabel(props))}</p>
            <div class="row">
              <button type="submit" class="primary" disabled={busy()}>{busy() ? t('obUnlocking') : t('obUnlockPassword')}</button>
              <button type="button" class="link" disabled={busy()} onClick={() => { setPassword(''); setTyping(false); setError(null); }}>{t('obCancel')}</button>
            </div>
          </form>
        </Show>
      </Show>
      <Show when={typedFirst()}>
        <p class="hint unlock-saved" data-unlock-saved-path>
          {t('obRememberedBefore', deviceLabel(props))}{' '}
          <button type="button" class="link" disabled={busy()} onClick={() => void unlock()}>{busy() ? t('obUnlocking') : isMobilePlatform(platformFor(props)) ? t('obUnlockBiometrics') : t('obUnlockTouchId')}</button>
        </p>
      </Show>
      </Show>
      <Show when={error() && props.attemptsLeft != null}>
        <p data-unlock-attempts>{t('obAttemptsLeft', props.attemptsLeft!)}</p>
      </Show>
      {/* The warning above says the same thing once a day has passed: one fact, said once. */}
      <Show when={!props.lockedADay}><p class="hint" data-locked-unwatched>{t('obLockedPaymentsFail')}</p></Show>
      <Show when={displayedError()}><p role="alert">{displayedError()}</p></Show>
    </section>
    {/* The hub is the starter provider of a test-network build: a build for real bitcoin names none, and a box that says it has no hub shows none. */}
    <Show when={!mainnetBuild() && props.hub !== false}><HubTrustInfo level={2} initiallyOpen={!lockedHubTrustHidden()} onHide={hideLockedHubTrust} /></Show>
  </div>;
}

const REMEMBER_TEXT = {
  phone: 'BitSov encrypts it with a key in this phone’s secure hardware that only opens with biometrics. Next time, unlock with biometrics instead of typing it.',
  iPhone: 'BitSov saves it on this iPhone, protected by biometrics. Next time, unlock with biometrics instead of typing it.',
  iPad: 'BitSov saves it on this iPad, protected by biometrics. Next time, unlock with biometrics instead of typing it.',
  Mac: 'BitSov saves it in this Mac’s Keychain, protected by Touch ID. Next time, unlock with Touch ID instead of typing it.',
} as const;
const REMEMBER_BUTTON = {
  phone: 'Remember on this phone (biometrics)',
  iPhone: 'Remember on this iPhone (biometrics)',
  iPad: 'Remember on this iPad (biometrics)',
  Mac: 'Remember on this Mac (Touch ID)',
} as const;

/**
 * After a typed-password unlock the node accepted. The host already
 * holds that password; the renderer only answers yes or no. Rendered outside
 * LockedNode, which unmounts as soon as the node reports unlocked.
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
  return <section class="panel" data-remember-unlock aria-live="polite">
    <Show
      when={!saved()}
      fallback={<>
        <p data-remember-saved>{t('obPasswordSaved', deviceLabel(props), biometricLabel(props))}</p>
        <button class="link" onClick={() => props.onDone()}>{t('obClose')}</button>
      </>}
    >
      <h2>Unlocked. Remember the password on this {wordsFor(props).device}?</h2>
      <p>{REMEMBER_TEXT[wordsFor(props).device]}</p>
      <p class="hint">If the {platformFor(props) === 'android' ? 'enrolled biometrics' : platformFor(props) === 'ios' ? 'faces or fingerprints' : 'fingerprints'} on this {wordsFor(props).device} change, the saved copy stops opening. Type the password once more and choose Remember to replace it.</p>
      <p class="hint">If your device’s approval key also stops working, another approved owner device or the box must unlock the node first. Then set up {isMobilePlatform(platformFor(props)) ? 'biometric' : 'Touch ID'} approvals again before unlocking from this device.</p>
      <div class="row">
        <button class="primary" data-remember-yes disabled={busy()} onClick={() => void choose(true)}>{busy() ? t('obSaving') : REMEMBER_BUTTON[wordsFor(props).device]}</button>
        <button class="link" data-remember-no disabled={busy()} onClick={() => void choose(false)}>Not now</button>
      </div>
      <Show when={error()}><p role="alert">{error()}</p></Show>
    </Show>
  </section>;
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
