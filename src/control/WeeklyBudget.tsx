import { TestMoneyMark } from './testMoney';
import { createEffect, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import { language, t } from '../i18n';
import { deviceWord, isMobilePlatform } from '../platform';
import type { ActionError, SpendView } from './types';
import { BETA_DAY_MSAT, BETA_PER_PAYMENT_MSAT, BETA_WEEK_MSAT } from './betaSpendLimits';
import {
  approvalSats, refusalText, secondsLeft, termLines,
  WEEKLY_BUDGET_TERMS, type ApprovalView, type WeeklyBudgetTerms, type WeeklyOffer,
} from './ownerApproval';

/** The four figures a press asks for. */
type Asked = NonNullable<WeeklyOffer['asked']>;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };

export type WeeklyActions = {
  /** POST /pair/approval-request for exactly the terms the card shows at the press (the renderer never shapes signed bytes). */
  weeklyAsk: (terms: WeeklyBudgetTerms) => Promise<Outcome<ApprovalView>>;
  /** The host checks, re-reads, signs and posts this pairing's own request (self approval only). */
  weeklySelfApprove: (opId: string, approvalMessage: string) => Promise<Outcome<ApprovalView>>;
  /** After approval: the host withdraws the console request and asks again inside the budget. */
  weeklyOpen: () => Promise<Outcome<SpendView>>;
  approvalStatus: (opId: string) => Promise<Outcome<ApprovalView>>;
  /** Whether signing this card would bring a Touch ID sheet, by the host's own rule. Absent: it does. */
  weeklyPrompts?: () => Promise<boolean>;
};

/** How often a request waiting on the other device is read again. */
export const WEEKLY_POLL_MS = 3_000;
/** The longest wait between reads while the node cannot answer just now. */
export const WEEKLY_POLL_MAX_MS = 30_000;
/**
 * Refusals that say only that the node could not answer just now (unreachable,
 * rate limited, a server error): the request may still be valid, so it is
 * read again, each time a little later. Anything else ends the wait.
 */
const TRANSIENT = new Set(['node', 'approval_rate_limited', 'approval_unsaved']);

/** The node's weekly terms in a view, or null for any other request. */
const viewTerms = (v: ApprovalView | null): WeeklyBudgetTerms | null =>
  (v && v.request.kind === 'weekly_budget' ? v.request.terms : null);

/**
 * A self approval signs only the terms this app asked for: every number in
 * the node's request must equal WEEKLY_BUDGET_TERMS (the host checks again).
 */
export const asksForOurTerms = (v: ApprovalView, ours: WeeklyOffer['asked'] = WEEKLY_BUDGET_TERMS): boolean => {
  const terms = viewTerms(v);
  const want = ours ?? WEEKLY_BUDGET_TERMS;
  return terms !== null
    && terms.weekly_msat === want.weekly_msat
    && terms.daily_msat === want.daily_msat
    && terms.per_call_max_msat === want.per_call_max_msat
    && terms.days === want.days;
};

const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

/** The pause's end, in the app language and the owner's own clock. */
/**
 * A key-change pause in hours the Mac must still be on and awake: the box
 * counts it only while it runs, so on a laptop a date would mislead. From the
 * box's own end time and the box's now (this computer's clock moved by the
 * box's, when known), rounded up; never less than one hour.
 */
export const pauseHoursText = (untilMs: number, boxNowMs = Date.now()) => {
  const hours = Math.max(1, Math.ceil((untilMs - boxNowMs) / 3_600_000));
  return hours === 1 ? t('awakeHour') : t('awakeHours', hours);
};

/** " Your Mac must be on and awake meanwhile." when the box runs on this Mac; else nothing. */
export const macAwakeText = (onThisMac: boolean | undefined) => (onThisMac ? ` ${t('macAwakeMeanwhile')}` : '');

export const pausedUntilText = (ms: number) =>
  new Date(ms).toLocaleString(language() === 'da' ? 'da-DK' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/**
 * Where spending waits on the box (node #696): instead of the console card,
 * one request for a week of messaging, approved once on an owner device.
 * When this Mac is the box's only owner device (the node marks its request
 * `self_approval`), Touch ID here approves it; otherwise the other device
 * does. During a key-change pause it says so in one plain line; the console
 * card stays only under Other ways, as the owner's last resort.
 */
export function WeeklyBudgetCard(props: { offer: WeeklyOffer; actions: WeeklyActions; now: number; stays?: JSX.Element; other?: JSX.Element }) {
  // Whether this press brings a Touch ID sheet: the host's own rule says (unknown → it does, as today).
  const [prompts, setPrompts] = createSignal(true);
  createEffect(() => {
    if (!props.offer.self || !props.actions.weeklyPrompts) { setPrompts(true); return; }
    let current = true;
    onCleanup(() => { current = false; });
    void props.actions.weeklyPrompts().then((p) => { if (current && alive) setPrompts(p); }, () => { if (current && alive) setPrompts(true); });
  });
  const mobile = isMobilePlatform();
  const device = () => (mobile ? (deviceWord() === 'iPad' ? 'iPad' : t('phone')) : t('uiMac'));
  const tap = () => (mobile ? t('biometrics') : t('uiTouchID'));
  const [phase, setPhase] = createSignal<'idle' | 'busy' | 'waiting' | 'opening'>('idle');
  const [view, setView] = createSignal<ApprovalView | null>(null);
  // One value for a press: the terms on the card at that moment, asked for and shown until the
  // request ends (refused, cancelled or run out: dropped; approved: kept while the box opens it).
  const [pressed, setPressed] = createSignal<Asked | null>(null);
  const ended = (message: string) => { setError(message); setPressed(null); setPhase('idle'); };
  const [stillOpening, setStillOpening] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // Every answer that lands after the card is gone is dropped: nothing is
  // signed or opened from a card the owner no longer sees.
  let alive = true;
  onCleanup(() => { alive = false; });
  const said = (e: ActionError) => (e.code.startsWith('approval_') || e.code === 'device_cancelled' ? refusalText(e.code, e) : e.message);

  const open = async () => {
    if (!alive) return;
    setPhase('opening');
    const r = await props.actions.weeklyOpen();
    if (!alive) return;
    if (!r.ok) { ended(said(r.error)); return; }
    // The node opens the window by itself; until it does, the card is usable
    // again and says that the approved request still waits.
    if (r.value.state !== 'open') { setStillOpening(true); setPhase('idle'); }
  };
  const ask = async () => {
    if (phase() !== 'idle' || props.offer.pausedUntilMs || props.offer.quiet) return;
    // What is on the card at this press, taken before anything changes, is what is asked and shown.
    const onScreen = terms();
    setPressed(onScreen);
    setError(null);
    setStillOpening(false);
    setPhase('busy');
    const r = await props.actions.weeklyAsk(onScreen);
    if (!alive) return;
    if (!r.ok) { ended(said(r.error)); return; }
    // Never prompt for, or wait on, numbers other than the ones this card showed and asked for.
    if (!asksForOurTerms(r.value, onScreen)) { ended(t('weeklyAskTermsDiffer')); return; }
    if (r.value.self_approval === true) {
      const a = await props.actions.weeklySelfApprove(r.value.op_id, r.value.approval_message);
      if (!alive) return;
      if (!a.ok) { ended(said(a.error)); return; }
      await open();
      return;
    }
    setView(r.value);
    setPhase('waiting');
  };

  // A request on the other device: read it again until it is used or runs out.
  // A read the node could not answer just now is retried, waiting longer each
  // time, until the request's own time is up.
  createEffect(() => {
    const v = view();
    if (phase() !== 'waiting' || !v) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ranOut = () => { setView(null); ended(t('weeklyAskExpired')); };
    const read = async (waited: number) => {
      timer = undefined;
      let r: Outcome<ApprovalView>;
      try { r = await props.actions.approvalStatus(v.op_id); } catch { r = { ok: false, error: { code: 'node', message: '' } }; }
      if (!alive || !current || phase() !== 'waiting' || view()?.op_id !== v.op_id) return;
      if (r.ok && r.value.status === 'consumed') { await open(); return; }
      if (r.ok && r.value.status === 'expired') { ranOut(); return; }
      if (!r.ok && (!TRANSIENT.has(r.error.code) || secondsLeft(v, Date.now()) <= 0)) { ranOut(); return; }
      const next = r.ok ? WEEKLY_POLL_MS : Math.min(waited * 2, WEEKLY_POLL_MAX_MS);
      timer = setTimeout(() => void read(next), next);
    };
    timer = setTimeout(() => void read(WEEKLY_POLL_MS), WEEKLY_POLL_MS);
    onCleanup(() => { current = false; if (timer !== undefined) clearTimeout(timer); });
  });

  // A press under way (or approved and opening): its own terms. Otherwise what this card asks on
  // this box now, never more than it allows.
  const terms = (): Asked => {
    const ours = pressed() ?? props.offer.asked ?? WEEKLY_BUDGET_TERMS;
    return { daily_msat: ours.daily_msat, weekly_msat: ours.weekly_msat, per_call_max_msat: ours.per_call_max_msat, days: ours.days };
  };
  return (
    <div class="approval weekly-budget" data-weekly-budget={phase()}>
      {/* The box did not answer its terms just now: no old figures, and no button that would approve on them. */}
      <Show when={props.offer.quiet && !props.offer.pausedUntilMs}>
        <p class="hint" role="status" data-weekly-quiet>{t('weeklyBoxQuiet')}</p>
      </Show>
      {/* A request already under way (one waiting on another device, say) is still said beside it. */}
      <Show when={!props.offer.quiet || props.offer.pausedUntilMs || phase() !== 'idle' || stillOpening()}>
      <Show when={props.offer.pausedUntilMs} fallback={<>
        {/* One heading, the amounts, one button; the rest under Details. The card states on its own all
            that is approved: with one press no sheet may repeat it. */}
        {/* Where this Mac approves it itself nobody is asked: the heading names the budget, not a request. */}
        <p><strong data-weekly-title>{props.offer.self ? t('weeklySelfTitle') : t('weeklyAskTitle')}</strong> <TestMoneyMark /></p>
        <p data-weekly-terms-line>
          {t('weeklyAskTerms', approvalSats(terms().daily_msat), approvalSats(terms().weekly_msat), approvalSats(terms().per_call_max_msat), terms().days)}
        </p>
        <Show when={props.offer.below}>
          {(b) => <p class="hint" data-weekly-box-below>{t('weeklyBoxBelowBeta', approvalSats(b().perPaymentMsat), approvalSats(b().dayMsat), approvalSats(b().weekMsat), approvalSats(BETA_PER_PAYMENT_MSAT), approvalSats(BETA_DAY_MSAT), approvalSats(BETA_WEEK_MSAT))}</p>}
        </Show>
        <Show when={phase() === 'waiting' && view()}>
          {(v) => <>
            <p class="hint" role="status" data-weekly-waiting>{t('weeklyAskWaiting', clock(secondsLeft(v(), props.now)))}</p>
            <details class="quiet-detail" data-weekly-terms>
              <summary>{t('weeklyAskExactTerms')}</summary>
              <ul role="list"><For each={termLines(v())}>{(line) => <li>{line}</li>}</For></ul>
            </details>
          </>}
        </Show>
        <Show when={phase() === 'busy' && props.offer.self && prompts()}>
          <p class="hint" role="status" data-weekly-busy>{t('weeklyAskBusy', tap())}</p>
        </Show>
        <Show when={phase() === 'opening'}>
          <p class="hint" role="status" data-weekly-opening>{t('weeklyAskOpening')}</p>
        </Show>
        <Show when={phase() === 'idle' && stillOpening()}>
          <p class="hint" role="status" data-weekly-still-opening>{t('weeklyAskStillOpening')}</p>
        </Show>
        <Show when={(phase() === 'idle' && !props.offer.quiet) || phase() === 'busy'}>
          <div class="form-actions">
            <button type="button" class="primary soft money" data-weekly-ask data-weekly-prompts={prompts() ? 'yes' : 'no'} disabled={phase() !== 'idle'} onClick={() => void ask()}>
              {props.offer.self ? (prompts() ? t('weeklyAskSelfButton', tap()) : t('weeklyAskSelfButtonPlain')) : t('weeklyAskOtherButton')}
            </button>
          </div>
        </Show>
        <details class="quiet-detail" data-weekly-details>
          <summary>{t('uiDetails')}</summary>
          <p class="hint" data-weekly-exact>{t('weeklyAskExact')}</p>
          <p class="hint" data-weekly-hint>{props.offer.self ? t('weeklyAskSelfHint', device()) : t('weeklyAskOtherHint')}</p>
          <Show when={props.stays}>{props.stays}</Show>
        </details>
      </>}>
        {(until) => <p class="spend-line" data-weekly-paused>
          <span class="dot warn" /> <span class="line-text">{t('weeklyPaused', pauseHoursText(until(), props.offer.boxNowMs ?? props.now))}{macAwakeText(props.offer.onThisMac)}</span>
        </p>}
      </Show>
      </Show>
      <Show when={error()}>
        <p class="err-note" role="alert" data-weekly-error>{error()}</p>
      </Show>
      <Show when={props.offer.pausedUntilMs && props.stays}>{props.stays}</Show>
      <Show when={props.other}>
        <details class="other-ways" data-other-ways open={props.offer.pausedUntilMs ? true : undefined}>
          <summary>{t('uiOtherWays')}</summary>
          {props.other}
        </details>
      </Show>
    </div>
  );
}
