import { createMemo, createSignal, type JSX, Match, Show, Switch } from 'solid-js';
import { t as tr } from '../i18n';
import { copyPlainText } from '../assistant/copy';
import { qrSvg } from '../qr';
import './requestCards.css';
import { cleanPurpose, requestIn } from './bolt11';
import { AmountWithExact } from './ExactAmount';
import { TestMoneyMark } from './testMoney';
import { amount, clock, day, sats, satUnit } from './format';
import { peerPlainName } from './state';
import { heldText, heldWhen, type PaymentRecords, payerState } from './paymentRecords';
import type { InvoiceAmount } from './types';

/** "Paid at 14:02." from the box's own time; the day too when it was another one; no time when the box gave none. */
export function paidWhen(at: number | null, now: number): string {
  if (at === null) return tr('chatPaidPlain');
  return day(at) === day(now) ? tr('chatPaidAt', clock(at)) : tr('chatPaidOn', day(at), clock(at));
}
/** Said before a request is sent and on it while it can be paid: nothing takes it back before the time the request itself carries. */
export const requestFinal = (at: number, now: number) => (day(at) === day(now) ? tr('chatRequestFinalToday', clock(at)) : tr('chatRequestFinalOn', day(at), clock(at)));
const expiresWhen = (at: number, now: number) => (day(at) === day(now) ? tr('chatExpiresToday', clock(at)) : tr('chatExpiresOn', day(at), clock(at)));

/**
 * A payment request someone sent the owner. Display only: Pay opens the
 * composer's amount-first review, and only its confirm pays. "Paid" comes only
 * from the box's record (see {@link payerState}).
 */
export function RequestCard(props: {
  inv: InvoiceAmount;
  name: string;
  now: number;
  blocked: boolean;
  records?: PaymentRecords;
  /** The box's reply to a payment of it made here since the app started. */
  session?: { status: string; at: number };
  payee: JSX.Element;
  /** The check of a pending result, shown while this one is not settled. */
  check?: JSX.Element;
  /** This box cannot pay a request at all (payOnce.ts): no Pay, one line, and the code for another wallet. */
  cannotPay?: boolean;
  /** Why this box cannot pay it from here; default: it cannot pay requests yet. */
  cannotWhy?: string;
  /** This box takes each request once, also after a payment that failed for good. */
  onceOnly?: boolean;
  /** A payment of it with no answer holds back every other request at this box (its one-payment approval). */
  holdsOthers?: boolean;
  onPay: (bolt11: string) => void;
}) {
  const hash = () => props.inv.payment_hash;
  const state = () => payerState({
    settled: props.records?.settled(hash()) ?? null, record: props.records?.record(hash()), tried: props.records?.tried(hash()) ?? false,
    unknown: props.records?.unknown?.(hash()) ?? false, paying: props.records?.paying?.(hash()) ?? false, onceOnly: props.onceOnly,
    // By the box's clock from its last read, where it gave one; else this computer's.
    session: props.session?.status, expired: props.inv.expires_at_ms <= (props.records?.boxNow?.(props.now) ?? props.now),
  });
  const paidAt = () => props.records?.settled(hash())?.at ?? (props.session?.status === 'settled' ? props.session.at : null);
  /** What it cost, from the box's own record: the amount and the fee really paid. Without a fee there, nothing. */
  const cost = () => {
    const paid = props.records?.settled(hash());
    return paid?.fee === undefined ? '' : ` ${amount(paid.msat ?? props.inv.amount_msat, 'up')}. ${tr('extraNetworkFee', amount(paid.fee, 'up'))}`;
  };
  const purpose = () => (props.inv.description === null ? null : cleanPurpose(props.inv.description));
  const [asking, setAsking] = createSignal(false);
  const ask = async () => {
    if (asking()) return;
    setAsking(true);
    try { await props.records?.refresh(hash()); } finally { setAsking(false); }
  };
  /** Paid from another window or device since the last read: the card says so, and no review opens. */
  const pay = async () => {
    if (asking() || props.cannotPay) return;
    await ask();
    if (state() === 'payable' && !props.blocked) props.onPay(props.inv.bolt11);
  };
  /** No proof either way: the most that may have left, as reviewed and never passed by the box, then what the box does now. */
  const mostLeft = (then?: string) => {
    const line = () => {
      const most = props.records?.mostLeft?.(hash()) ?? null;
      return [most === null ? null : tr('payMayHaveLeft', amount(most, 'up')), then].filter(Boolean).join(' ');
    };
    return <Show when={line()}>{(l) => <span class="hint" data-request-most>{l()}</span>}</Show>;
  };
  return (
    <div class="request-card" data-request-card data-request-msat={props.inv.amount_msat} data-request-status={state()}>
      <span class="kind">{tr('chatPaymentRequestFrom')} {props.name}</span>
      <span class="sats big">{sats(props.inv.amount_msat, 'up', true)} <span class="unit">{satUnit(props.inv.amount_msat, 'up')}</span></span>
      <TestMoneyMark />
      <Show when={purpose()} fallback={<span class="hint">{tr('chatNoPurposeGiven')}</span>}>
        <span class="purpose" data-request-purpose>{tr('chatFor')} {purpose()}</span>
      </Show>
      {props.payee}
      <Switch>
        <Match when={state() === 'settled'}><span class="request-paid" role="status" data-request-paid>{paidWhen(paidAt(), props.now)}{cost()}</span></Match>
        <Match when={state() === 'unknown'}>
          <span class="request-paid" role="status" data-request-unknown>{tr('payUnknownFinal')}</span>
          {mostLeft(tr('payBoxStoppedWaiting'))}
        </Match>
        <Match when={state() === 'paying'}><span class="hint" role="status" data-request-paying>{tr('chatRequestPaying')}</span></Match>
        <Match when={state() === 'unresolved'}>
          <span class="request-paid" role="status" data-request-unresolved>{tr('chatPaymentNotResolved')}</span>
          {mostLeft()}
          <Show when={props.holdsOthers && props.records?.tried(hash())}>
            <span class="hint" data-request-held>{heldText(props.inv.amount_msat, heldWhen(props.records?.heldFrom?.(hash()), props.inv.expires_at_ms, props.records?.boxOffset?.() ?? null), true)}</span>
          </Show>
          {props.check}
        </Match>
        <Match when={state() === 'untold'}>
          <span class="request-paid" role="status" data-request-untold>{tr('chatPaymentCannotTell', props.name)}</span>
          {mostLeft()}
          <Show when={props.holdsOthers && props.records?.tried(hash())}>
            <span class="hint" data-request-held>{heldText(props.inv.amount_msat, heldWhen(props.records?.heldFrom?.(hash()), props.inv.expires_at_ms, props.records?.boxOffset?.() ?? null), true)}</span>
          </Show>
          {props.check}
        </Match>
        <Match when={state() === 'checking'}><span class="hint" role="status" data-request-checking>{tr('chatRequestChecking')}</span></Match>
        <Match when={state() === 'expired'}><span class="hint" data-request-expired>{tr('chatRequestExpiredAskAgain', props.name)}</span></Match>
        <Match when={state() === 'used'}><span class="request-paid" role="status" data-request-used>{tr('chatRequestUsedAskNew', props.name)}</span></Match>
        <Match when={state() === 'unread'}>
          <span class="hint" role="status" data-request-unread>{tr('chatRequestBoxDidNotAnswer')}</span>
          <button type="button" class="soft" data-request-ask disabled={asking()} onClick={() => void ask()}>{tr('chatRequestAskAgain')}</button>
        </Match>
        <Match when={state() === 'payable' && props.cannotPay}>
          <span class="hint" role="status" data-request-cannot>{props.cannotWhy ?? tr('payCannotYet')} {tr('requestPayElsewhere')}</span>
          <span class="hint">{expiresWhen(props.inv.expires_at_ms, props.now)}</span>
          <RequestQr bolt11={props.inv.bolt11} />
          <CopyInvoice bolt11={props.inv.bolt11} />
        </Match>
        <Match when={state() === 'payable'}>
          <span class="hint">{expiresWhen(props.inv.expires_at_ms, props.now)} {tr('chatNothingPaidUntilConfirm')}</span>
          <button type="button" class="primary money" data-request-pay disabled={props.blocked || asking()} onClick={() => void pay()}>{tr('uiPay')}</button>
        </Match>
      </Switch>
    </div>
  );
}

/**
 * A request the owner sent, or made and has not sent yet: what was asked, and
 * whether this box was paid. Nothing says who paid: a Lightning payment does not tell.
 */
export function OwnRequestCard(props: { msat: number; purpose: string | null; expiresAtMs: number; hash: string | null; /** The contact's id; null in no one's chat. Named by the owner's name for them, never their own. */ to: string | null; now: number; records?: PaymentRecords; children?: JSX.Element }) {
  const record = () => (props.hash ? props.records?.record(props.hash) : undefined);
  /** Paid to this box. An invoice of someone else's, sent on, is never "paid" here. */
  const paid = () => {
    const kept = props.hash ? props.records?.settled(props.hash) : null;
    return kept?.direction === 'received' ? kept : null;
  };
  const expired = () => props.expiresAtMs <= props.now;
  // Right after expiry the last word is the box's: until it answers, neither "expired" nor "paid" is said.
  const checking = () => expired() && !!props.records && !!props.hash && record() === undefined;
  return (
    <div class="request-card own" data-own-request data-request-msat={props.msat} data-own-request-status={paid() ? 'paid' : checking() ? 'checking' : expired() ? 'expired' : 'open'}>
      <span class="kind">{props.to ? tr('chatYourRequestTo', peerPlainName(props.to)) : tr('chatYourRequest')}</span>
      <span class="sats big"><AmountWithExact msat={props.msat} round="down" nowrap /></span>
      <TestMoneyMark />
      <Show when={props.purpose}><span class="purpose" data-request-purpose>{tr('chatFor')} {props.purpose}</span></Show>
      <Switch>
        <Match when={paid()}>
          {(p) => <span class="request-paid" role="status" data-own-request-paid>{paidWhen(p().at, props.now)}{p().msat !== null ? ` ${tr('chatYouReceived', amount(p().msat!, 'down'))}` : ''}</span>}
        </Match>
        <Match when={checking()}><span class="hint" role="status">{tr('chatRequestChecking')}</span></Match>
        <Match when={expired()}><span class="hint" data-request-expired>{tr('chatRequestExpired')}</span></Match>
        <Match when={true}><span class="hint" data-own-request-open>{requestFinal(props.expiresAtMs, props.now)}</span></Match>
      </Switch>
      <Show when={!paid() && !expired()}>{props.children}</Show>
    </div>
  );
}

/** The request as a code another wallet can scan. */
export function RequestQr(props: { bolt11: string }) {
  const qr = createMemo(() => {
    try { return qrSvg(props.bolt11.toUpperCase()); } catch { return null; }
  });
  return (
    <Show when={qr()}>
      {(q) => (
        <svg class="qr" data-request-qr viewBox={`0 0 ${q().extent} ${q().extent}`} shape-rendering="crispEdges" role="img" aria-label={tr('chatInvoiceAsAQRCode')}>
          <rect width={q().extent} height={q().extent} fill="#ffffff" />
          <path d={q().path} fill="#000000" />
        </svg>
      )}
    </Show>
  );
}

/** Copies the invoice for another wallet. The text itself is never printed in the chat. */
export function CopyInvoice(props: { bolt11: string }) {
  const [done, setDone] = createSignal<'ok' | 'fail' | null>(null);
  return (
    <>
      <button type="button" class="link" data-copy-invoice onClick={() => { setDone(null); void copyPlainText(props.bolt11).then(() => setDone('ok'), () => setDone('fail')); }}>{tr('chatCopyInvoice')}</button>
      <Show when={done()}>{(d) => <span class="hint" role="status">{d() === 'ok' ? tr('caCopied') : tr('chatCopyInvoiceFailed')}</span>}</Show>
    </>
  );
}

/** Words of the owner's that wait, failed or are on their way: a request is named, never printed as its text. */
export function OwnText(props: { text: string }) {
  return <Show when={requestIn(props.text)} fallback={props.text}>{(r) => <span data-own-request-text>{tr('chatRequestLine', amount(r().msat, 'down'))}{r().purpose ? ` · ${r().purpose}` : ''}</span>}</Show>;
}
