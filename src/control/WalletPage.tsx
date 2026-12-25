import { t as tr } from '../i18n';
import { usePairingActivity } from '../pairingActivity';
import { createAmountDraft } from './amountDraft';
import { StarterBalance, type StarterBalanceProps } from './StarterBalance';
import { activityLabel, onchainMore, spendNow, type SpendNow } from './wallet';
import { t } from '../i18n';
import { StripIsMark, TestMoneyFirst, TestMoneyMark, testStripShown } from './testMoney';
import { shortPayee } from './bolt11';
import { Group, PhoneBar, PhoneTitle, Row } from './phoneParts';
import { IfBoxBreaks, NotDone, notDone, RECENT, type AskAnswer, ShareCode, RecentMoney, WalletButtons, WaitingMoney, WalletFigure, WalletRows } from './PhoneWallet';
import { SettledPayment } from './SettledPayment';
import { NodeText, plainLine, SoftError } from './SoftError';
import { DelayedSpinner } from './DelayedSpinner';
import { capInvoiceMsat, fundingGate, type FundingGate } from './fundingGate';
import { CapLines, WordsFirst } from './FundingGateNote';
/**
 * The Wallet page: full screen from the avatar menu. Node-reported balance and
 * spendability, Receive, Send, Channels and Activity.
 *
 * Money: this page adds no way to pay. Send calls the composer's own `pay`
 * and `keysend` actions (the host's invoice decode, spend window, budget book
 * and all-in ceiling), behind the same one-confirm review: frozen when shown,
 * consumed at dispatch, withdrawn by any edit. Receiving pays nothing.
 */
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, Show, Switch, type JSX } from 'solid-js';
import { scanCancelled } from '../pairingScanner';
import { qrSvg } from '../qr';
import { copyPlainText } from '../assistant/copy';
import { deviceWord } from '../platform';
import { AmountWithExact } from './ExactAmount';
import { amount as fmtAmount, allIn, clock, day, groupDigits, routingFee, sats, satsWhole, satUnit, seenAt, shortId } from './format';
import { ambiguousThousands, amountText, inPaymentBounds, MAX_PAYMENT_MSAT, MIN_PAYMENT_MSAT, parseAmount } from './amountInput';
import { denom } from './prefs';
import type { BudgetView, CustodyMode, FundingAddress, InvoiceAmount, InvoiceStatus, InvoiceView, Message, PaymentReceipt, SpendView, WalletOverview } from './types';
import { INVOICE_PAYMENTS_TARGET, KEYSEND_PAYMENTS_TARGET, sendPrecheck } from './sendPrecheck';
import { CustodyBadgeView } from './custody';
import { spendLine } from './state';
import type { PayPath } from './payOnce';
import { keptCost } from './messageCosts';
import type { WalletSeen } from './walletSeen';
import {
  gatherActivity,
  ofBox,
  ofNoBox,
  activityTotals, bitcoinUri, channelWords, filterActivity, loggedActivity, mergeActivity, messageActivity, moneyMoved, openInvoices, ranOut, readRecipient,
  sortedChannels, splitBalance, statusWords, updateInvoice,
  type Activity, type DirectionFilter, type KindFilter, type LoggedActivity,
} from './wallet';

type Outcome<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };

export type WalletTab = 'activity' | 'channels' | 'receive' | 'send';

/** The composer's own money actions, bound to the Wallet's receipts. */
export type WalletActions = {
  /** A key-change pause the box reported, unix ms; null without one. */
  approvalsPausedUntil?: () => number | null;
  readInvoice: (bolt11: string) => Promise<Outcome<InvoiceAmount>>;
  /** `maxMsat` is the cap the review showed; it is sent as is. */
  pay: (bolt11: string, msat: number, maxMsat: number) => Promise<Outcome<PaymentReceipt>>;
  keysend: (pubkey: string, msat: number, memo: string, maxMsat: number) => Promise<Outcome<PaymentReceipt>>;
  invoice: (msat: number, note: string) => Promise<Outcome<unknown>>;
  /** The one tap that asks the node to open the ten-minute window. Pays nothing. */
  approve: () => Promise<void>;
  /** How a request is paid from here (payOnce.ts); absent keeps the window. */
  payPath?: () => PayPath;
  payCannotText?: () => string;
  /** This app runs its box on this Mac: only what that box can do is offered. */
  oneMac?: () => boolean;
};

/** Reads only. */
export type WalletReads = {
  fundingAddress: () => Promise<FundingAddress>;
  invoiceStatus: (bolt11: string) => Promise<InvoiceStatus>;
  messages: (id: string) => Promise<Message[]>;
};

const unitName = () => (denom() === 'btc' ? 'BTC' : 'sats');
const QR = (props: { value: string; label: string }) => {
  const qr = createMemo(() => {
    try {
      return qrSvg(props.value);
    } catch {
      return null;
    }
  });
  return (
    <Show when={qr()}>
      {(q) => (
        <svg class="qr wallet-qr" viewBox={`0 0 ${q().extent} ${q().extent}`} shape-rendering="crispEdges" role="img" aria-label={props.label} data-wallet-qr>
          <rect width={q().extent} height={q().extent} fill="#ffffff" />
          <path d={q().path} fill="#000000" />
        </svg>
      )}
    </Show>
  );
};

export function CopyButton(props: { text: string; label: string }) {
  // 'copied' only after the copy really worked; 'failed' says so instead.
  const [done, setDone] = createSignal<false | 'copied' | 'failed'>(false);
  let timer: number | undefined;
  onCleanup(() => window.clearTimeout(timer));
  return (
    <button
      type="button"
      class="soft wallet-copy"
      data-wallet-copy
      onClick={() => void copyPlainText(props.text).then(() => 'copied' as const, () => 'failed' as const).then((r) => {
        setDone(r);
        window.clearTimeout(timer);
        timer = window.setTimeout(() => setDone(false), r === 'failed' ? 4000 : 1500);
      })}
    >
      {done() === 'copied' ? t('extraCopied') : done() === 'failed' ? t('extraCopyFailedSelectItByHand') : props.label}
    </button>
  );
}

function AmountInput(props: { data: string; label: string; value: string; onInput: (v: string) => void; optional?: boolean; cleared?: boolean }) {
  const problem = (): string | null => {
    if (props.value.trim() === '') return null;
    if (ambiguousThousands(props.value, denom())) return t('amountUseSpaces');
    const msat = parseAmount(props.value, denom());
    if (msat === null) return t('uiUseDigitsAndOneDotAtMostDecimals', denom() === 'btc' ? 11 : 3);
    return inPaymentBounds(msat) ? null : t('uiBetweenAnd', fmtAmount(MIN_PAYMENT_MSAT, 'up'), fmtAmount(MAX_PAYMENT_MSAT, 'up'));
  };
  return (
    <>
      <label class="amount-field wallet-amount" classList={{ invalid: problem() !== null }} style={{ '--digits': String(Math.max(1, Math.min(props.value.length, 12))) }}>
        <input
          {...{ [props.data]: '' }}
          class="amount-input"
          inputmode="decimal"
          autocomplete="off"
          placeholder="0"
          value={props.value}
          onInput={(e) => props.onInput(e.currentTarget.value)}
          aria-label={t('extraIn', props.label, unitName(), props.optional ? t('extraOptional') : '')}
          aria-invalid={problem() !== null}
        />
        <span class="amount-unit">{unitName()}</span>
      </label>
      <Show when={props.cleared}><p class="hint" role="status" data-amount-cleared>{t('amountDraftCleared')}</p></Show>
      <Show when={problem()}>{(p) => <p class="hint" data-amount-invalid>{p()}</p>}</Show>
    </>
  );
}

const typedMsat = (text: string): number | null => {
  const msat = parseAmount(text, denom());
  return msat !== null && inPaymentBounds(msat) ? msat : null;
};

export function WalletPage(props: {
  /** The box's own network and Lightning key: a bill for another network or from this box is refused before its review. */
  homeNetwork?: string | null;
  ownLightningKey?: string | null;
  tab: WalletTab;
  onTab: (t: WalletTab) => void;
  onClose: () => void;
  /** Phone tab content, below the persistent status and above the tab bar. */
  embedded?: boolean;
  /** Opens the page with the owner's own limits (a phone). */
  onLimits?: () => void;
  /** Holds the camera up to a bill's code, where this device can. The camera shows under the page. */
  onScanBill?: () => Promise<string>;
  /** Ends that scan: the page's own way out of it. */
  onCancelScan?: () => Promise<void>;
  /** Opens this app's page in the phone's settings, where the camera is allowed. */
  onAppSettings?: () => Promise<void>;
  /** A person's name as a phone's lists write it. */
  personName?: (id: string) => string;
  /** The one line about the box, beside the phone page's title. */
  phoneLine?: JSX.Element;
  /** Set while the box is away: when `wallet` was read. */
  seenAt?: number | null;
  wallet: WalletOverview | null;
  walletError?: string;
  /** The last wallet read found the box still getting ready: words, and no figures. */
  walletWaiting?: boolean;
  moneyBlocked: boolean;
  /** A payment result is not known yet: no new payment until it is checked (the reason), else null. */
  paymentHold?: string | null;
  /** A payment's result is not known yet (check first, or unsettled in the budget): figures may change. */
  paymentOpen?: boolean;
  /** This app holds its paid sends until a check knows that result (check first). */
  spendHeld?: boolean;
  /** The last figure read with no payment open, and what the open ones can take at most (null: not known). */
  before?: WalletSeen | null;
  openMsat?: number | null;
  spend: SpendView | null;
  /** The budget book and the node grant: Send checks its limits before Confirm. */
  budget?: BudgetView | null;
  /** The one tap that opens the ten-minute window (the composer's SpendBar). */
  spendGate: JSX.Element;
  pendingResult?: JSX.Element;
  /** Asks the box again about the payments made here whose result is not known. Reads only. */
  onAskPayment?: (id: string) => Promise<AskAnswer>;
  /** Whether a payment may have been paid and must not be paid again: its own line is open, or it is the one held. */
  maybePaid?: (a: LoggedActivity) => boolean;
  /** The payment this app holds its sends for is known by now: no card says it may be paid. */
  heldKnown?: boolean;
  starter?: StarterBalanceProps;
  now: number;
  ownId: string;
  /** Contacts and rooms whose node history the activity reads. */
  histories: string[];
  /** Contacts are still being read, so the list of histories is not known yet. */
  historiesPending?: boolean;
  /** Contacts could not be read, so some histories are missing. */
  historiesIncomplete?: boolean;
  /** Messages already loaded in threads (live ones included). */
  threadMessages: Message[];
  nameOf: (id: string) => string;
  actions: WalletActions;
  reads: WalletReads;
  onRefresh: () => void;
  onReconnect?: () => void | Promise<void>;
  /** Where the seed lives, as the node reports it; absent when not reported. */
  custody?: CustodyMode | null;
  reportedCustody?: CustodyMode | null;
  /** Recovery words and beta cap, as the shell reads them; absent, read here for this box. */
  fundGate?: FundingGate;
}) {
  const split = () => (props.wallet && !props.walletWaiting ? splitBalance(props.wallet) : null);
  // A failed reload leaves an old snapshot in props.wallet: what can be spent is then not known.
  const notReady = () => props.moneyBlocked || !!props.walletError;
  /** The stored figure while the box is away: shown only with the time it was read. */
  const stored = () => {
    const sats = props.seenAt ? spendNow(props.wallet, false, props.ownId) : null;
    return typeof sats === 'number' ? { sats, at: props.seenAt! } : null;
  };
  const [starterOpen, setStarterOpen] = createSignal(false);
  /** A payment is out from the send page: its answer is told there, so nothing takes that page away meanwhile. */
  const [sendBusy, setSendBusy] = createSignal(false);

  // Invoices we issued: read whether they were paid while this page is open.
  // Each invoice keeps its own last read: one that could not be read, or that the node
  // could not place, says so on that invoice only, never on another.
  let reading = false;
  const askedLate = new Set<string>();
  const [invoiceChecks, setInvoiceChecks] = createSignal<Record<string, InvoiceCheck>>({});
  const readInvoices = async () => {
    if (reading) return;
    reading = true;
    try {
      const now = Date.now();
      // One whose time ran out is asked about once per opening of this page, until the box places it.
      const open = openInvoices(ofBox(loggedActivity(), props.ownId), now).filter((a) => !ranOut(a, now) || !askedLate.has(a.id)).slice(0, 10);
      const checks: Record<string, InvoiceCheck> = {};
      for (const a of open) {
        const status = await props.reads.invoiceStatus(a.bolt11!).catch(() => null);
        if (!status) checks[a.bolt11!] = 'unread';
        else if (status.state === 'unknown') { checks[a.bolt11!] = 'unknown'; if (ranOut(a, now)) askedLate.add(a.id); }
        else updateInvoice(a.id, status, now);
      }
      setInvoiceChecks(checks);
    } finally {
      reading = false;
    }
  };
  const invoiceCheck = (bolt11: string | undefined): InvoiceCheck | undefined => (bolt11 ? invoiceChecks()[bolt11] : undefined);
  createEffect(() => {
    void readInvoices();
    const timer = window.setInterval(() => void readInvoices(), 4000);
    onCleanup(() => window.clearInterval(timer));
  });

  // On a phone the wallet is one page; sending, getting and the two pages behind its rows are pages of their own.
  const phone = () => props.embedded === true && !starterOpen();
  const [behind, setBehind] = createSignal<'all' | 'broken' | 'waiting' | null>(null);
  createEffect(on(() => props.tab, () => setBehind(null), { defer: true }));
  const home = () => phone() && props.tab === 'activity' && behind() === null;
  const phoneTitle = () => props.tab === 'receive' ? tr('walletGetMoney') : props.tab === 'send' ? tr('walletSendMoney') : props.tab === 'activity' && behind() === 'all' ? tr('walletMovements') : props.tab === 'activity' && behind() === 'waiting' ? t('walletWaitingTitle') : tr('walletIfBoxBreaks');
  /** What comes back and what does not, with the box's own figures and channels. */
  const broken = () => phone() && (behind() === 'broken' || props.tab === 'channels');
  /** A page of its own may have a step behind it (the bill read, the code made): its way back leads there first. */
  let stepBack: (() => boolean) | null = null;
  const onStep = (back: (() => boolean) | null) => { stepBack = back; };
  const goHome = () => { if (stepBack?.()) return; setBehind(null); props.onTab('activity'); };
  const activity = createActivity(props);
  const openItems = () => activity.all().filter((a) => notDone(a, props.now)).slice(0, 5);
  // Each page of a phone's wallet begins at its top, not where the last one was scrolled to.
  let body: HTMLDivElement | undefined;
  const toTop = () => { if (phone() && body) body.scrollTop = 0; };
  createEffect(on([() => props.tab, behind], toTop, { defer: true }));

  const tabs: { id: WalletTab; label: string }[] = [
    { id: 'activity', get label() { return t('uiActivity'); } },
    { id: 'channels', get label() { return t('uiChannels'); } },
    { id: 'receive', get label() { return t('uiReceive'); } },
    { id: 'send', get label() { return t('uiSend'); } },
  ];

  /** The box's figures and what comes back: the head of a computer's wallet, and the details behind a phone's page about a broken box. */
  const balance = () => (
    <section class="wallet-hero" data-wallet-balance={phone() ? undefined : ''}>
      <TestMoneyMark />
      <Show when={!phone()}><TestMoneyFirst /></Show>
      <Show when={split()} fallback={<Show when={!props.walletError} fallback={<SoftError message={props.walletError!} data="wallet-read" onReconnect={props.onReconnect ?? props.onRefresh} />}><Show when={props.walletWaiting} fallback={<DelayedSpinner />}><p class="hint" role="status" data-money-not-ready>{t('moneyNotReady')}</p></Show></Show>}>
        {(s) => (
          <>
            {/* What the person can spend now, and what comes back. On a computer both stand here, never folded.
                On a phone the figure and "your saved words don't bring everything back" stand in sight on the
                wallet's page whenever there is a channel; the whole warning is one press away, on the page
                "If your box breaks". That page does not stand in for a warning before money is first put in. */}
            {/* 0 is a known figure, so the test is null, not falsy. */}
            {/* While this app holds its sends, nothing can be spent from it, so the figure gives way. */}
            <Show when={!phone()}>
            <Show when={!props.spendHeld} fallback={<p class="wallet-spend-now held" data-wallet-spend-held>{tr('walletSpendHeld')}</p>}>
            <Show when={spendNow(props.wallet, notReady(), props.ownId) !== null} fallback={
              <Show when={stored()} fallback={<p class="wallet-spend-now unknown" data-wallet-spend-unknown>{tr('walletSpendUnknown')}</p>}>
                {/* The box is away: the figure as last read, with its time, never as what can be spent now. */}
                {(v) => <p class="wallet-spend-now stored" data-wallet-spend-stored={v().sats}><span>{fmtAmount(v().sats * 1000, 'down')}</span><span class="hint" data-wallet-seen-at>{seenAt(v().at)}</span></p>}
              </Show>}>
              <Show when={spendNow(props.wallet, notReady(), props.ownId) !== 'connecting'} fallback={<p class="wallet-spend-now unknown" data-wallet-spend-connecting>{tr('walletConnecting')}</p>}>
              {(() => { const n = () => spendNow(props.wallet, notReady(), props.ownId) as number; return <p class="wallet-spend-now" data-wallet-spend-now={n()}>{n() === 1 ? tr('walletSpendNowOne') : tr('walletSpendNow', groupDigits(String(n())))}</p>; })()}
              </Show>
              {/* Unsettled elsewhere does not hold this app, but the figure is not final. */}
              <Show when={props.paymentOpen}><p class="hint" data-wallet-spend-may-change>{tr('walletSpendableMayChange')}</p></Show>
            </Show>
            </Show>
            </Show>
            <Show when={(props.wallet?.channels.length ?? 0) > 0}>
              <p class="hint" data-wallet-channel-words-alone>{tr('walletChannelWordsAlone')}</p>
              <Show when={props.actions.oneMac?.() === true}><p class="hint" data-wallet-channel-close-cannot>{tr('walletChannelCloseCannotYet')}</p></Show>
              <p class="hint" data-wallet-channel-comes-back>{tr('walletChannelComesBack')}</p>
            </Show>
            <Show when={onchainMore(props.wallet, notReady()) !== null}>
              {(() => { const m = onchainMore(props.wallet, notReady())!; return <>
                <p class="hint" data-wallet-onchain-more={m}>{m === 1 ? tr('walletOnchainMoreOne') : tr('walletOnchainMore', groupDigits(String(m)))}</p>
                <p class="hint" data-wallet-coins-come-back>{tr('walletCoinsComeBack')}</p>
              </>; })()}
            </Show>
            <CustodyBadgeView mode={props.custody} reportedMode={props.reportedCustody} />
            {/* After a failed read these are the last figures and nobody can say of when: they show only with their time. */}
            <Show when={!props.walletError || props.seenAt}>
            <details class="wallet-categories" data-wallet-categories>
            <summary>{tr('walletWhatsInside')}</summary>
            <Show when={props.seenAt}>{(at) => <p class="hint">{seenAt(at())}</p>}</Show>
            <span class="label">{t('uiNodeReportedTotal')}</span>
            <span class="wallet-total" data-balance-total={s().total}
              style={{ '--wallet-amount-chars': String(sats(s().total, 'down').length), '--wallet-unit-chars': String(satUnit(s().total, 'down').length) }}>
              {sats(s().total, 'down')}<span class="unit">{satUnit(s().total, 'down')}</span>
            </span>
            <span class="hint" data-balance-pending={s().pending ?? 'unknown'}>
              {s().pending === null ? t('uiPendingOnChainUnknown') : t('uiPending', fmtAmount(s().pending!, 'down'))}
            </span>
            <Show when={s().hasBreakdown} fallback={<>
              <div class="wallet-split">
                <div class="split" data-balance-spendable="unknown">
                  <span class="split-name">{t('uiSpendable')}</span>
                  <span class="split-amount unknown">{t('uiUnknown')}</span>
                  <span class="hint">{t('uiFundsAvailableToSpendExcludingReservesAndLocked')}</span>
                </div>
                <div class="split" data-balance-reserved="unknown">
                  <span class="split-name">{t('uiReservedChannelFeeReserve')}</span>
                  <span class="split-amount unknown">{t('uiUnknown')}</span>
                  <span class="hint">{t('uiHeldBackForChannelClosingFeesUnavailableTo')}</span>
                </div>
                <div class="split" data-balance-closing="unknown">
                  <span class="split-name">{t('uiClosingLocked')}</span>
                  <span class="split-amount unknown">{t('uiUnknown')}</span>
                  <span class="hint">{t('uiWaitingForAChannelClosureOrTimeLock')}</span>
                </div>
              </div>
              <p class="hint wallet-basis" data-wallet-basis>
                {t('uiYourNodeReportsOneTotalButDoesNot')}
              </p>
            </>}>
              <div class="wallet-split">
                <div class="split" data-balance-lightning={s().lightning ?? 'unknown'}>
                  <span class="split-name">{t('uiLightningSpendableOutboundCapacity')}</span>
                  <span class="split-amount" classList={{ unknown: s().lightning === null }}>{s().lightning === null ? t('uiUnknown') : fmtAmount(s().lightning!, 'down')}</span>
                  <span class="hint">{t('uiOutboundCapacityNotAGuaranteeAPaymentOf')}</span>
                  <Show when={props.paymentOpen}><span class="hint" data-balance-lightning-open>{t('walletSpendableMayChange')}</span></Show>
                </div>
                <div class="split" data-balance-onchain-total={s().onchainTotal ?? 'unknown'}>
                  <span class="split-name">{t('uiOnChainTotal')}</span>
                  <span class="split-amount" classList={{ unknown: s().onchainTotal === null }}>{s().onchainTotal === null ? t('uiUnknown') : fmtAmount(s().onchainTotal!, 'down')}</span>
                  <span class="hint">{t('uiTotalOnChainWalletFundsIncludingUnconfirmedFunds')}</span>
                </div>
                <div class="split" data-balance-onchain={s().onchain ?? 'unknown'}>
                  <span class="split-name">{t('uiOnChainSpendable')}</span>
                  <span class="split-amount" classList={{ unknown: s().onchain === null }}>{s().onchain === null ? t('uiUnknown') : fmtAmount(s().onchain!, 'down')}</span>
                  <span class="hint">{t('uiSpendableAfterConfirmationRequirementsAndTheAnchorReserve')}</span>
                </div>
                <div class="split" data-balance-reserved={s().reserved ?? 'unknown'}>
                  <span class="split-name">{t('uiReservedAnchorClosingFees')}</span>
                  <span class="split-amount" classList={{ unknown: s().reserved === null }}>{s().reserved === null ? t('uiUnknown') : fmtAmount(s().reserved!, 'down')}</span>
                  <span class="hint">{t('uiOnChainFundsHeldForAnchorChannelClosing')}</span>
                </div>
                <div class="split" data-balance-closing={s().closing ?? 'unknown'}>
                  <span class="split-name">{t('uiClosingClosuresAndSweeps')}</span>
                  <span class="split-amount" classList={{ unknown: s().closing === null }}>{s().closing === null ? t('uiUnknown') : fmtAmount(s().closing!, 'down')}</span>
                  <span class="hint">{t('uiTrackedClosuresTimeLocksAndSweepsSomeProceeds')}</span>
                </div>
                <Show when={(s().contested ?? 0) > 0}>
                  <div class="split" data-balance-contested={s().contested}>
                    <span class="split-name">{t('uiContested')}</span>
                    <span class="split-amount">{fmtAmount(s().contested!, 'down')}</span>
                    <span class="hint">{t('uiConditionalClaimsNotGuaranteedWalletFundsOrSpendable')}</span>
                  </div>
                </Show>
              </div>
              <p class="hint wallet-basis" data-wallet-basis>
                {t('uiTheseCategoriesOverlapAndDoNotAddUp')}
              </p>
            </Show>
            </details>
            </Show>
          </>
        )}
      </Show>
      <p class="hint wallet-basis" data-wallet-online>
        {t('uiYourHomeNodeMustStayOnlineToMonitor')}
      </p>
      <Show when={!phone()}><div class="wallet-actions">
        <button type="button" class="primary soft money" data-wallet-go="receive" onClick={() => props.onTab('receive')}>{t('uiReceive')}</button>
        <button type="button" class="primary soft money" data-wallet-go="send" onClick={() => props.onTab('send')}>{t('uiSend')}</button>
      </div></Show>
    </section>
  );

  return (
    <StripIsMark.Provider value={() => phone() && testStripShown()}>
    <div class="wallet-page" role={props.embedded && !starterOpen() ? "region" : "dialog"} aria-modal={props.embedded && !starterOpen() ? undefined : true} data-wallet-overlay={props.embedded && starterOpen() ? "true" : undefined} aria-label={t('uiWallet')} data-wallet-page={props.tab}>
      {/* As a tab on a phone it is a page with a title, not a layer with a way back. */}
      <Show when={props.embedded && !starterOpen()} fallback={
      <header class="wallet-top">
        <button type="button" class="link" data-wallet-close data-ios-back={starterOpen() ? undefined : 'wallet'} ref={(el) => queueMicrotask(() => el.isConnected && el.focus())} onClick={() => starterOpen() ? setStarterOpen(false) : props.onClose()} aria-label={starterOpen() ? t('uiBack450') : `${t('uiBack450')}, ${t('uiCloseWallet')}`}>{t('uiBack450')}</button>
        <h1>{t(starterOpen() ? 'starterTitle' : 'uiWallet')}</h1>
        <Show when={!starterOpen()}><button type="button" class="link" data-wallet-refresh onClick={() => props.onRefresh()}>{t('uiRefresh')}</button></Show>
      </header>}>
        <Show when={home()} fallback={<PhoneBar title={phoneTitle()} route="wallet" onBack={goHome} />}>
          <PhoneTitle title={t('uiWallet')} link={props.phoneLine} />
        </Show>
      </Show>

      <div class="wallet-body" ref={(el) => { body = el; }} classList={{ 'phone-wallet': phone() }}>
        <Show when={home()}>
          <WalletFigure wallet={props.wallet} ownId={props.ownId} error={props.walletError} waiting={props.walletWaiting} blocked={props.moneyBlocked}
            held={props.spendHeld} before={props.before} openMsat={props.openMsat} open={props.paymentOpen} seenAt={props.seenAt} onReconnect={props.onReconnect ?? props.onRefresh} onWaiting={() => setBehind('waiting')} />
          <WalletButtons away={!!props.seenAt} held={props.spendHeld} onSend={() => props.onTab('send')} onReceive={() => props.onTab('receive')} />
        </Show>
        <Show when={props.starter}>
          <StarterBalance {...props.starter!} open={starterOpen()} onOpen={() => { if (!sendBusy()) setStarterOpen(true); }} onHidden={() => setStarterOpen(false)} />
        </Show>
        <Show when={!starterOpen()}>
        <Show when={!phone() || props.tab === 'send'}>{props.pendingResult}</Show>
        <Show when={home()}>
          <NotDone items={openItems()} now={props.now} held={!!props.spendHeld && !props.heldKnown} open={!!props.paymentOpen} check={props.pendingResult} onAsk={props.onAskPayment} maybe={(a) => props.maybePaid?.(a as LoggedActivity) ?? false}
            unread={(a) => { const c = invoiceCheck((a as LoggedActivity).bolt11); return c === 'unknown' ? tr('caInvoiceStateUnknown') : c === 'unread' ? tr('caInvoiceNotChecked') : null; }} />
          <RecentMoney rows={activity.gathered().filter((g) => !g.item || !notDone(g.item, props.now)).slice(0, RECENT)} now={props.now} nameOf={props.personName ?? props.nameOf} incomplete={!activity.loading() && activity.incomplete()}
            status={(a) => invoiceWords(a, props.now, invoiceCheck((a as LoggedActivity).bolt11))} amount={(a) => <ActivityAmount a={a} />} onAll={() => setBehind('all')} />
          <WalletRows wallet={props.wallet} onLimits={() => props.onLimits?.()} onBroken={() => setBehind('broken')} />
        </Show>
        <Show when={!phone()}>{balance()}</Show>
        <Show when={phone() && props.tab === 'activity' && behind() === 'waiting'}><WaitingMoney wallet={props.wallet} blocked={props.moneyBlocked || !!props.walletError} /></Show>
        <Show when={broken()}>
          <IfBoxBreaks />
          <details class="phone-technical" data-wallet-technical>
            <summary>{t('phoneTechnical')}</summary>
            {balance()}
            <ChannelsView ownId={props.ownId} wallet={props.wallet} nameOf={props.nameOf} error={props.walletError} waiting={props.walletWaiting} onReconnect={props.onReconnect} />
          </details>
        </Show>

        <Show when={!phone()}><div class="modes soft wallet-tabs" role="tablist" aria-label={t('uiWallet')}>
          <For each={tabs}>
            {(t) => (
              <button type="button" role="tab" aria-selected={props.tab === t.id} data-wallet-tab={t.id} onClick={() => props.onTab(t.id)}>{t.label}</button>
            )}
          </For>
        </div></Show>

        <Switch>
          <Match when={props.tab === 'activity' && !home() && !broken() && behind() !== 'waiting'}>
            <ActivityView activity={activity} nameOf={props.personName ?? props.nameOf} now={props.now} invoiceCheck={invoiceCheck} onReceive={() => props.onTab('receive')} />
          </Match>
          <Match when={props.tab === 'channels' && !phone()}>
            <ChannelsView ownId={props.ownId} wallet={props.wallet} nameOf={props.nameOf} error={props.walletError} waiting={props.walletWaiting} onReconnect={props.onReconnect} />
          </Match>
          <Match when={props.tab === 'receive'}>
            <ReceiveView phone={phone()} onStep={onStep} onShown={toTop} moneyBlocked={props.moneyBlocked} wallet={props.wallet} actions={props.actions} reads={props.reads} now={props.now} invoiceCheck={invoiceCheck}
              gate={props.fundGate ?? fundingGate(props.ownId, props.wallet)} />
          </Match>
          <Match when={props.tab === 'send'}>
            <SendView phone={phone()} onStep={onStep} onShown={toTop} onScan={props.onScanBill} onCancelScan={props.onCancelScan} onAppSettings={props.onAppSettings} onBusy={setSendBusy} moneyBlocked={props.moneyBlocked} hold={props.paymentHold ?? null} spend={props.spend} spendGate={props.spendGate} now={props.now} actions={props.actions}
              budget={props.budget ?? null} spendableSats={spendNow(props.wallet, notReady(), props.ownId)}
              homeNetwork={props.homeNetwork ?? null} ownLightningKey={props.ownLightningKey ?? null} />
          </Match>
        </Switch>
        </Show>
      </div>
    </div>
    </StripIsMark.Provider>
  );
}

// ---- activity ----------------------------------------------------------------

const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: 'all', get label() { return t('extraAll'); } },
  { id: 'messages', get label() { return t('extraMessages'); } },
  { id: 'calls', get label() { return t('extraCalls'); } },
  { id: 'payments', get label() { return t('extraPayments'); } },
];
const DIRECTION_FILTERS: { id: DirectionFilter; label: string }[] = [
  { id: 'all', get label() { return t('extraInAndOut'); } },
  { id: 'in', get label() { return t('extraReceived'); } },
  { id: 'out', get label() { return t('extraSent'); } },
];
const ICON: Record<Activity['kind'], string> = { message: '✉', call: '☎', file: '▤', payment: '⚡', invoice: '⚡' };
/** A payment whose result is not known yet: a still, muted mark. Not a spinner (nothing may be working on
 * it) and not the payment's bright mark (that is for one that went through). Its words say the rest. */
export const OPEN_MARK = '◷';
const paymentOpen = (a: Activity) => a.kind === 'payment' && a.status !== 'settled' && a.status !== 'failed';

/** One sentence for "no channels", wherever it shows (Wallet → Channels, Settings → Wallet). */
export const NO_CHANNELS = () => tr('caNoChannelsYetAChannelIsHowYourNode');

/** How many messages the host reads at a time (`control.rs`, DEFAULT_PAGE). */
const HISTORY_PAGE = 50;

/** The movements this app can tell: the latest page of each history, and its own log of payments and invoices. */
function createActivity(props: {
  ownId: string;
  histories: string[];
  /** Contacts are still being read, so the list of histories is not known yet. */
  historiesPending?: boolean;
  /** Contacts could not be read, so some histories are missing. */
  historiesIncomplete?: boolean;
  threadMessages: Message[];
  reads: Pick<WalletReads, 'messages'>;
}) {
  const [read, setRead] = createSignal<Message[]>([]);
  const [reading, setLoading] = createSignal(true);
  // A page that came back full may not be the whole history: from where it was read, per person.
  const [readFrom, setReadFrom] = createSignal<Record<string, number>>({});
  // How many histories could not be read: "no payments" is only true when all of them were.
  const [unread, setUnread] = createSignal(0);
  // The latest page of each contact's and room's history, read once per open.
  createEffect(on(() => props.histories.join(), () => {
    setLoading(true);
    let failed = 0;
    void Promise.all(props.histories.map((id) => props.reads.messages(id).catch(() => { failed++; return [] as Message[]; }))).then((pages) => {
      setRead(pages.flat());
      setReadFrom(Object.fromEntries(pages.flatMap((page, i) => (page.length >= HISTORY_PAGE ? [[props.histories[i].toLowerCase(), Math.min(...page.map((m) => m.timestamp))]] : []))));
      setUnread(failed);
      setLoading(false);
    });
  }));
  const all = createMemo(() => mergeActivity(
    messageActivity([...read(), ...props.threadMessages], props.ownId),
    ofBox(loggedActivity(), props.ownId),
  ));
  const gathered = createMemo(() => gatherActivity(all(), (id) => keptCost(props.ownId, id), (who) => readFrom()[who.toLowerCase()] ?? null));
  return { all, gathered, loading: () => reading() || props.historiesPending === true, incomplete: () => unread() > 0 || props.historiesIncomplete === true };
}

/** What a movement was: a sign only for money that moved, and in words when nothing was paid. */
function ActivityAmount(props: { a: Activity }) {
  const a = () => props.a;
  return <>
    {a().msat === null ? '' : <AmountWithExact msat={a().msat!} round={a().direction === 'in' ? 'down' : 'up'} prefix={!moneyMoved(a()) ? '' : a().direction === 'in' ? '+' : '−'} />}
    {a().kind === 'payment' && a().status === 'failed' ? <span data-activity-nothing-paid>{` · ${t('walletNothingWasPaid')}`}</span> : ''}
  </>;
}

function ActivityRow(props: { a: Activity; status: string | null; nameOf: (id: string) => string; dated?: boolean }) {
  const a = props.a;
  return <li class="wallet-row" data-activity={a.kind} data-activity-dir={a.direction} data-activity-id={a.id}>
    <span class={paymentOpen(a) ? 'wallet-icon open' : `wallet-icon ${a.kind}`} aria-hidden="true"
      data-activity-open-mark={paymentOpen(a) ? '' : undefined}>{paymentOpen(a) ? OPEN_MARK : ICON[a.kind]}</span>
    <span class="wallet-row-main">
      <span class="wallet-row-title">{activityLabel(a)}</span>
      <span class="hint">
        {a.who ? `${props.nameOf(a.who)} · ` : ''}{props.dated ? `${day(a.at)} · ` : ''}{clock(a.at)}{props.status ? ` · ${props.status}` : ''}
      </span>
    </span>
    <span class="wallet-row-amount" classList={{ in: a.direction === 'in', pending: a.kind === 'invoice' && a.status !== 'paid' }}><ActivityAmount a={a} /></span>
  </li>;
}

function ActivityView(props: {
  /** The Wallet's Receive, offered when nothing has happened yet. */
  onReceive?: () => void;
  activity: ReturnType<typeof createActivity>;
  nameOf: (id: string) => string;
  now: number;
  invoiceCheck?: (bolt11: string | undefined) => InvoiceCheck | undefined;
}) {
  const [kind, setKind] = createSignal<KindFilter>('all');
  const [direction, setDirection] = createSignal<DirectionFilter>('all');
  const { all, loading, incomplete } = props.activity;
  const shown = createMemo(() => filterActivity(all(), kind(), direction()));
  const totals = () => activityTotals(shown());
  const earlier = createMemo(() => filterActivity(ofNoBox(loggedActivity()), kind(), direction()));

  return (
    <section class="wallet-panel" data-wallet-activity>
      <div class="wallet-filters">
        <div class="modes soft small" role="radiogroup" aria-label={t('extraWhat')}>
          <For each={KIND_FILTERS}>
            {(f) => <button type="button" role="radio" aria-checked={kind() === f.id} data-activity-filter={f.id} onClick={() => setKind(f.id)}>{f.label}</button>}
          </For>
        </div>
        <div class="modes soft small" role="radiogroup" aria-label={t('extraDirection')}>
          <For each={DIRECTION_FILTERS}>
            {(f) => <button type="button" role="radio" aria-checked={direction() === f.id} data-activity-direction={f.id} onClick={() => setDirection(f.id)}>{f.label}</button>}
          </For>
        </div>
      </div>
      <Show when={!loading() && incomplete()}><p class="err-note" role="status" data-activity-incomplete>{t('caActivityNotComplete')}</p></Show>
      <TestMoneyMark />
      <p class="wallet-totals" data-activity-totals>
        <span>{t('extraReceived')} <strong data-activity-in={totals().in}><AmountWithExact msat={totals().in} round="down" /></strong></span>
        <span>{t('extraSent')} <strong data-activity-out={totals().out}><AmountWithExact msat={totals().out} round="up" /></strong></span>
        <Show when={totals().unknown > 0}>
          <span class="hint" data-activity-unknown={totals().unknown}>{t('walletAmountNotKnownYet', fmtAmount(totals().unknown, 'up'))}</span>
        </Show>
      </p>
      <Show when={!loading() || shown().length > 0} fallback={<DelayedSpinner label={tr('waitActivity')} />}>
        <ul class="wallet-list" data-activity-list>
          <For each={shown()} fallback={
            kind() === 'all' && direction() === 'all'
              ? incomplete() ? null : (
                <li class="empty hint" data-activity-empty="none">
                  {t('extraNoPaymentsYetPaymentsYouSendAndReceive')}
                  <Show when={props.onReceive}>
                    {' '}<button type="button" class="link" data-activity-receive onClick={() => props.onReceive!()}>{t('uiReceive')}</button>
                  </Show>
                </li>
              )
              : <li class="empty hint" data-activity-empty="filtered">{t('extraNothingMatchesThisFilter')}</li>
          }>
            {(a, i) => <>
              <Show when={i() === 0 || day(shown()[i() - 1].at) !== day(a.at)}><li class="wallet-day">{day(a.at)}</li></Show>
              <ActivityRow a={a} status={invoiceWords(a, props.now, props.invoiceCheck?.((a as LoggedActivity).bolt11))} nameOf={props.nameOf} />
            </>}
          </For>
        </ul>
      </Show>
      <Show when={earlier().length}>
        <section data-activity-earlier>
          <h3 class="wallet-day">{t('movedEarlier')}</h3>
          <ul class="wallet-list"><For each={earlier()}>{(a) => <ActivityRow a={a} dated status={invoiceWords(a, props.now, undefined)} nameOf={props.nameOf} />}</For></ul>
        </section>
      </Show>
      <p class="hint" data-activity-scope>
        {t('extraMessagesAndCallsAreTheLatestYourNode')} {deviceWord() === 'computer' ? t('uiMac') : deviceWord() === 'phone' ? t('phone') : deviceWord()}{t('extraYourNodeDoesNotListTheOthersYet')}
      </p>
    </section>
  );
}

// ---- channels ----------------------------------------------------------------

function ChannelsView(props: { ownId: string; wallet: WalletOverview | null; nameOf: (id: string) => string; error?: string; waiting?: boolean; onReconnect?: () => void | Promise<void> }) {
  const channels = () => sortedChannels(props.wallet?.channels ?? []);
  const open = () => channels().filter((c) => c.active);
  const connecting = () => spendNow(props.wallet, false, props.ownId) === 'connecting';
  const canSend = () => open().reduce((s, c) => s + c.local_balance_msat, 0);
  const canReceive = () => open().reduce((s, c) => s + c.remote_balance_msat, 0);
  return (
    <section class="wallet-panel" data-wallet-channels>
      <Show when={!props.waiting && props.wallet} fallback={<Show when={!props.error} fallback={<SoftError message={props.error!} data="channels-read" onReconnect={props.onReconnect} />}><Show when={props.waiting} fallback={<DelayedSpinner />}><p class="hint" role="status" data-money-not-ready>{t('moneyNotReady')}</p></Show></Show>}>
        <TestMoneyMark />
        <p class="wallet-totals" data-channels-summary>
          <span>{open().length}{' '}{tr('uiOf')}{' '}{channels().length}{' '}{tr('caOpen867')}</span>
          <Show when={!connecting()}>
          <span>{tr('caYouCanSend')}{' '}<strong>{fmtAmount(canSend(), 'down')}</strong></span>
          <span>{tr('caAndReceive')}{' '}<strong>{fmtAmount(canReceive(), 'down')}</strong></span>
          </Show>
        </p>
        <Show when={connecting()}><p data-channels-connecting>{tr('walletConnecting')}</p></Show>
        <ul class="wallet-channels">
          <For each={channels()} fallback={<li class="empty hint" data-channels-empty>{NO_CHANNELS()}</li>}>
            {(c) => {
              const words = () => channelWords(c);
              const out = () => (c.capacity_msat > 0 ? (c.local_balance_msat / c.capacity_msat) * 100 : 0);
              const inn = () => (c.capacity_msat > 0 ? (c.remote_balance_msat / c.capacity_msat) * 100 : 0);
              return (
                <li class="wallet-channel" data-channel={c.channel_id} data-channel-state={words().state}>
                  <div class="row">
                    <strong class="channel-peer" title={c.peer_pubkey}>{props.nameOf(c.peer_pubkey) === tr('uiYou') ? shortId(c.peer_pubkey) : props.nameOf(c.peer_pubkey)}</strong>
                    <span class={`contact-pill ${words().state === 'open' ? 'ok' : 'warn'}`} data-channel-pill>{words().title}</span>
                  </div>
                  <div class="channel-bar" aria-hidden="true">
                    <div class="out" style={{ width: `${out()}%` }} />
                    <div class="in" style={{ width: `${inn()}%` }} />
                  </div>
                  <dl class="channel-facts">
                    <dt>{tr('caYouCanSend')}</dt><dd data-channel-out={c.local_balance_msat}>{fmtAmount(c.local_balance_msat, 'down')}</dd>
                    <dt>{tr('caYouCanReceive')}</dt><dd data-channel-in={c.remote_balance_msat}>{fmtAmount(c.remote_balance_msat, 'down')}</dd>
                    <dt>{tr('caSize')}</dt><dd data-channel-capacity={c.capacity_msat}>{fmtAmount(c.capacity_msat, 'down')}</dd>
                  </dl>
                  <p class="hint" data-channel-words>{words().line}</p>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
      <p class="hint" data-budget-wallet-warning>
        {tr('caOpeningOrClosingAChannelIsAnOwnerAction')}</p>
    </section>
  );
}

// ---- receive -----------------------------------------------------------------

/** An open invoice's last read: it could not be read, or the node could not say whether it was paid. */
type InvoiceCheck = 'unread' | 'unknown';

/** An invoice the node could not place is neither paid nor unpaid: it says it is unknown. */
function invoiceWords(a: Activity, now: number, check: InvoiceCheck | undefined): string | null {
  if (a.kind === 'invoice' && a.status === 'waiting' && check === 'unknown') return tr('caInvoiceStateUnknown');
  return statusWords(a, now);
}

function ReceiveView(props: { phone?: boolean; onStep?: (back: (() => boolean) | null) => void; /** Another step of this page stands there now. */ onShown?: () => void; moneyBlocked: boolean; wallet: WalletOverview | null; actions: WalletActions; reads: WalletReads; now: number; invoiceCheck?: (bolt11: string | undefined) => InvoiceCheck | undefined; gate: FundingGate }) {
  const [how, setHow] = createSignal<'lightning' | 'onchain'>('lightning');
  const [amount, setAmount, amountCleared] = createAmountDraft();
  const [note, setNote] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  usePairingActivity(busy);
  const [error, setError] = createSignal<string | null>(null);
  const [invoice, setInvoice] = createSignal<InvoiceView | null>(null);
  const [address, setAddress] = createSignal<FundingAddress | null>(null);
  const [addressError, setAddressError] = createSignal<string | null>(null);
  const [addressRetry, setAddressRetry] = createSignal(0);
  const msat = () => typedMsat(amount());
  // Read and empty: the node would still make an invoice, but nobody could pay it.
  // A wallet not read yet is unknown, not empty.
  const noChannel = () => props.wallet?.channels.length === 0;
  // No address or invoice is made while the words are not saved or the box is at the beta cap.
  const held = () => !props.gate.words || props.gate.full;
  // Under the cap, an invoice asks for at most what is left; say so before it is made.
  const clamped = () => {
    const m = msat();
    return m !== null && props.gate.capSats !== null && capInvoiceMsat(m, props.gate) < m ? props.gate.roomMsat! / 1000 : null;
  };

  // A new amount or note is a new request: the shown invoice was for the old one.
  createEffect(on([amount, note, how], () => { setInvoice(null); setError(null); }, { defer: true }));
  createEffect(() => {
    addressRetry();
    if (how() !== 'onchain' || address() || props.moneyBlocked || held()) return;
    void props.reads.fundingAddress().then(
      (a) => { setAddress(a); setAddressError(null); },
      (e) => setAddressError(typeof e === 'string' ? e : (e as { message?: string })?.message ?? String(e)),
    );
  });

  const create = async (e: Event) => {
    e.preventDefault();
    const m = msat();
    if (props.moneyBlocked || held() || noChannel() || busy() || m === null) return;
    setBusy(true);
    setError(null);
    const r = await props.actions.invoice(m, note());
    setBusy(false);
    if (r.ok) setInvoice(r.value as InvoiceView);
    else setError(r.error.message);
  };
  const received = () => loggedActivity().find(a => a.kind === 'invoice' && a.bolt11 === invoice()?.bolt11);
  // This invoice's own last read: not read just now, or read but the node could not say.
  const check = () => (received()?.status === 'waiting' ? props.invoiceCheck?.(invoice()?.bolt11) : undefined);
  const status = () => {
    const inv = invoice();
    if (!inv) return null;
    const logged = received();
    if (check() === 'unknown') return tr('caInvoiceStateUnknown');
    return logged ? statusWords(logged, props.now) : t('extraWaitingToBePaid');
  };
  const uri = () => {
    const a = address();
    if (!a) return null;
    const typed = amount().trim() === '' ? null : msat();
    return typed === null && amount().trim() !== '' ? null : bitcoinUri(a.address, typed);
  };

  // A phone goes back one step: from the code to the amount, from the other way to the first.
  createEffect(() => {
    if (!props.phone) return;
    props.onStep?.(() => {
      if (invoice()) { setInvoice(null); return true; }
      if (how() === 'onchain') { setHow('lightning'); return true; }
      return false;
    });
    onCleanup(() => props.onStep?.(null));
  });
  createEffect(on(() => `${how()} ${!!invoice()}`, () => props.onShown?.(), { defer: true }));
  const paid = () => received()?.status === 'paid';
  /** On a phone: the amount, then the code to show. The other way in is one row at the foot. */
  const phonePage = () => (
    <section class="phone-pay" data-wallet-receive={how()}>
      <TestMoneyMark />
      <Show when={props.gate.words} fallback={<WordsFirst nodeId={props.gate.nodeId} />}>
      <Show when={!props.gate.full} fallback={<CapLines gate={props.gate} />}>
      <Show when={how() === 'onchain'} fallback={
        <Show when={invoice()} fallback={
          <form class="phone-pay-form" onSubmit={create}>
            <AmountInput data="data-receive-amount" label={t('receiveAmount')} value={amount()} onInput={setAmount} cleared={amountCleared()} />
            <CapLines gate={props.gate} />
            <Show when={clamped()}>{(room) => <p class="phone-pay-say" role="status" data-fund-cap-clamp>{t('fundCapClamp', satsWhole(room()))}</p>}</Show>
            <Show when={noChannel()}><p class="phone-pay-say" role="status" data-receive-no-channel>{NO_CHANNELS()}</p></Show>
            <Show when={props.moneyBlocked}><p class="phone-pay-say" role="status">{t('receiveNotReady')}</p></Show>
            <div class="phone-pay-foot">
              <button type="submit" class="phone-wide" data-receive-create disabled={props.moneyBlocked || noChannel() || busy() || msat() === null}>{busy() ? t('receiveCreating') : t('getMakeCode')}</button>
              <Group><Row name="receive-other" label={t('getOtherWays')} onOpen={() => setHow('onchain')} /></Group>
            </div>
          </form>
        }>
          {(inv) => <div class="phone-pay-form" data-receive-invoice data-receive-status={status() ?? ''}>
            <Show when={!paid()} fallback={<SettledPayment direction="received" msat={received()?.msat ?? null} />}>
              <p class="phone-pay-say">{t('getShowCode')}</p>
              <QR value={inv().bolt11.toUpperCase()} label={t('receiveInvoiceQR')} />
              <p class="phone-figure small"><span>{sats(inv().amount_msat, 'down')}</span><small>{satUnit(inv().amount_msat, 'down')}</small></p>
            </Show>
            <p class="phone-pay-say" classList={{ ok: paid() }} role="status" data-receive-state>{status()}</p>
            <Show when={!paid()}><p class="phone-pay-say">{t('getCodeUntil', clock(inv().expires_at_ms))}</p></Show>
            <Show when={check() === 'unread'}><p class="phone-pay-say" role="status" data-receive-unread>{tr('caInvoiceNotChecked')}</p></Show>
            <Show when={check() === 'unknown'}><p class="phone-pay-say" role="status" data-receive-unknown>{tr('caInvoiceUnknownHint')}</p></Show>
            <Show when={!paid()}><ShareCode text={inv().bolt11} /></Show>
          </div>}
        </Show>
      }>
        <div class="phone-pay-form">
          <p class="phone-pay-say">{t('getOnChain')}</p>
          <CapLines gate={props.gate} />
          <Show when={address()} fallback={
            <Show when={!props.moneyBlocked} fallback={<p class="phone-pay-say">{t('receiveNotReady')}</p>}>
              <Show when={addressError()} fallback={<DelayedSpinner label={tr('waitReceiveAddress')} />}>
                <div data-receive-error><SoftError message={addressError()!} summary={t('receiveNoAddress')} onReconnect={() => { setAddressError(null); setAddressRetry(n => n + 1); }} /></div>
              </Show>
            </Show>}>
            {(a) => <div class="phone-pay-form" data-receive-address={a().address}>
              <QR value={bitcoinUri(a().address, null) ?? a().address} label={t('receiveAddressQR')} />
              <code class="address">{a().address}</code>
              <p class="phone-pay-say">{t('getOnlyBitcoin', a().network ? t('receiveNetwork', a().network!) : '')}</p>
              <Show when={props.gate.capSats !== null && props.gate.heldSats !== null}>
                <p class="phone-pay-say" data-fund-cap-onchain>{t('fundCapOnchain', satsWhole(Math.max(0, props.gate.capSats! - props.gate.heldSats!)))}</p>
              </Show>
              <ShareCode text={a().address} />
            </div>}
          </Show>
        </div>
      </Show>
      <Show when={error()}>{(e) => <div data-receive-error><SoftError message={e()} /></div>}</Show>
      </Show>
      </Show>
    </section>
  );

  return (<Show when={!props.phone} fallback={phonePage()}>
    <section class="wallet-panel wallet-receive" data-wallet-receive={how()}>
      <TestMoneyMark />
      <Show when={props.gate.words} fallback={<WordsFirst nodeId={props.gate.nodeId} />}>
      <CapLines gate={props.gate} />
      <Show when={!props.gate.full}>
      <div class="modes soft" role="tablist" aria-label={t('receiveHow')}>
        <button type="button" role="tab" aria-selected={how() === 'lightning'} data-receive-how="lightning" onClick={() => setHow('lightning')}>{t('receiveLightning')}</button>
        <button type="button" role="tab" aria-selected={how() === 'onchain'} data-receive-how="onchain" onClick={() => setHow('onchain')}>{t('receiveOnChain')}</button>
      </div>
      <AmountInput data="data-receive-amount" label={t('receiveAmount')} value={amount()} onInput={setAmount} cleared={amountCleared()} optional={how() === 'onchain'} />
      <Show
        when={how() === 'lightning'}
        fallback={
          <>
            <p class="hint" data-receive-note>{t('receiveOptional')}</p>
            <Show when={amount().trim() !== '' && msat() !== null && uri() === null}>
              <p class="hint" data-receive-whole>{t('receiveWhole')}</p>
            </Show>
            <Show
              when={address()}
              fallback={
                <Show when={!props.moneyBlocked} fallback={<p class="hint">{t('receiveNotReady')}</p>}>
                  <Show when={addressError()} fallback={<DelayedSpinner label={tr('waitReceiveAddress')} />}>
                    <div data-receive-error><SoftError message={addressError()!} summary={t('receiveNoAddress')} onReconnect={() => { setAddressError(null); setAddressRetry(n => n + 1); }} /></div>
                  </Show>
                </Show>
              }
            >
              {(a) => (
                <div class="wallet-request" data-receive-address={a().address}>
                  <Show when={uri()}>{(u) => <QR value={u()} label={t('receiveAddressQR')} />}</Show>
                  <code class="address">{a().address}</code>
                  <div class="row wallet-request-actions">
                    <CopyButton text={a().address} label={t('receiveCopyAddress')} />
                  </div>
                  <p class="hint">
                    {t('receiveBitcoinOnly', a().network ? t('receiveNetwork', a().network!) : '')}
                  </p>
                  <Show when={props.gate.capSats !== null && props.gate.heldSats !== null}>
                    <p class="hint" data-fund-cap-onchain>{t('fundCapOnchain', satsWhole(Math.max(0, props.gate.capSats! - props.gate.heldSats!)))}</p>
                  </Show>
                </div>
              )}
            </Show>
          </>
        }
      >
        <form class="wallet-form" onSubmit={create}>
          <input data-receive-memo placeholder={t('receiveWhatFor')} value={note()} onInput={(e) => setNote(e.currentTarget.value)} aria-label={t('uiWhatItIsFor')} />
          <Show when={!invoice()}>
            <button type="submit" class="primary soft money" data-receive-create disabled={props.moneyBlocked || noChannel() || busy() || msat() === null}>
              {busy() ? t('receiveCreating') : t('uiCreateInvoice')}
            </button>
            <Show when={clamped()}>{(room) => <p class="hint" role="status" data-fund-cap-clamp>{t('fundCapClamp', satsWhole(room()))}</p>}</Show>
            <Show when={noChannel()} fallback={<p class="hint" data-receive-hint>{t('receiveHint')}</p>}>
              <p class="hint" role="status" data-receive-no-channel>{NO_CHANNELS()}</p>
            </Show>
          </Show>
        </form>
        <Show when={invoice()}>
          {(inv) => (
            <div class="wallet-request" data-receive-invoice data-receive-status={status() ?? ''}>
              <Show when={received()?.status === 'paid'} fallback={<>
                <QR value={inv().bolt11.toUpperCase()} label={t('receiveInvoiceQR')} />
                <span class="wallet-request-amount"><AmountWithExact msat={inv().amount_msat} round="down" /></span>
              </>}>
                <SettledPayment direction="received" msat={received()?.msat ?? null} />
              </Show>
              <span class="wallet-status" classList={{ ok: received()?.status === 'paid' }} data-receive-state>{status()}</span>
              <Show when={check() === 'unread'}><p class="hint" role="status" data-receive-unread>{tr('caInvoiceNotChecked')}</p></Show>
              <Show when={check() === 'unknown'}><p class="hint" role="status" data-receive-unknown>{tr('caInvoiceUnknownHint')}</p></Show>
              <code class="address" data-bolt11>{inv().bolt11}</code>
              <div class="row wallet-request-actions">
                <CopyButton text={inv().bolt11} label={t('receiveCopyInvoice')} />
                <button type="button" class="link" data-receive-new onClick={() => { setInvoice(null); setAmount(''); setNote(''); }}>{t('receiveNew')}</button>
              </div>
              <p class="hint">{t('receiveExpires', clock(inv().expires_at_ms))}</p>
            </div>
          )}
        </Show>
      </Show>
      <Show when={error()}>{(e) => <div data-receive-error><SoftError message={e()} /></div>}</Show>
      </Show>
      </Show>
    </section>
  </Show>);
}

// ---- send --------------------------------------------------------------------

/** One payment as it will be sent. `maxMsat` is the cap in that request: the review shows it, and the
 *  pay call sends it, so the two can never differ. */
type Review =
  | { kind: 'invoice'; bolt11: string; msat: number; maxMsat: number; payee: string; description?: string | null }
  | { kind: 'keysend'; pubkey: string; msat: number; maxMsat: number; memo: string };

/** An invoice's description, as its payee's own words: never as the app's. */
const payeeWrites = (words: string) => t('payPayeeWrites', t('payThePayee'), words.trim());

function SendView(props: {
  phone?: boolean; onStep?: (back: (() => boolean) | null) => void; /** Another step of this page stands there now. */ onShown?: () => void; onScan?: () => Promise<string>; onCancelScan?: () => Promise<void>; onAppSettings?: () => Promise<void>; /** Whether a payment is out from this page. */ onBusy?: (out: boolean) => void;
  moneyBlocked: boolean; hold: string | null; spend: SpendView | null; spendGate: JSX.Element; now: number; actions: WalletActions;
  budget: BudgetView | null; spendableSats: SpendNow;
  homeNetwork?: string | null; ownLightningKey?: string | null;
}) {
  const [amount, setAmount, amountCleared] = createAmountDraft();
  const [to, setTo] = createSignal('');
  const [memo, setMemo] = createSignal('');
  const [read, setRead] = createSignal<InvoiceAmount | null>(null);
  const [readError, setReadError] = createSignal<string | null>(null);
  const [review, setReview] = createSignal<Review | null>(null);
  const [busy, setBusy] = createSignal(false);
  usePairingActivity(busy);
  const [result, setResult] = createSignal<{ ok: boolean; text: string; settledMsat?: number } | null>(null);
  const line = () => spendLine(props.spend, props.now);
  const recipient = () => readRecipient(to());
  /** A request on the box's own Mac: one Touch ID pays it, or it cannot be paid yet (payOnce.ts). */
  const way = (): PayPath => {
    const r = recipient();
    if (r.kind === 'invoice') return props.actions.payPath?.() ?? 'window';
    return r.kind === 'node' && props.actions.oneMac?.() === true ? 'cannot' : 'window';
  };
  /** A spend window must be opened before this can pay. */
  const windowClosed = () => !line().open && way() === 'window';
  const msat = () => typedMsat(amount());

  // The host's decode of a pasted invoice: its amount and payee are the only ones shown.
  createEffect(on(to, (text) => {
    setRead(null);
    setReadError(null);
    const r = readRecipient(text);
    if (r.kind !== 'invoice') return;
    void props.actions.readInvoice(r.text).then((out) => {
      if (to() !== text) return;
      if (!out.ok) { setReadError(out.error.message); return; }
      setRead(out.value);
      // Amount first: an empty amount takes the invoice's; a typed one must match it.
      if (amount().trim() === '') setAmount(amountText(out.value.amount_msat, denom()));
    });
  }));
  // Any edit, or spending closing, withdraws the review. Nothing is paid until its own button.
  createEffect(on([amount, to, memo], () => { setReview(null); setResult(null); }, { defer: true }));
  createEffect(() => { if (props.moneyBlocked || props.hold || windowClosed() || way() === 'cannot') setReview(null); });

  const mismatch = () => {
    const r = read();
    const m = msat();
    return r && m !== null && r.amount_msat !== m ? r.amount_msat : null;
  };
  const planned = (): Review | null => {
    const m = msat();
    const r = recipient();
    if (m === null) return null;
    if (r.kind === 'invoice') {
      const inv = read();
      return inv && inv.amount_msat === m ? { kind: 'invoice', bolt11: inv.bolt11, msat: inv.amount_msat, maxMsat: allIn(inv.amount_msat), payee: inv.payee, description: inv.description } : null;
    }
    if (r.kind === 'node') return { kind: 'keysend', pubkey: r.pubkey, msat: m, maxMsat: allIn(m), memo: memo() };
    return null;
  };
  // Every limit the app already knows, checked before the press: the first that fails says why and keeps Review and Confirm off.
  const precheck = () => {
    const p = planned();
    if (!p) return null;
    const inv = read();
    return sendPrecheck({
      ready: !props.moneyBlocked && !props.hold,
      cooldown: false,
      cooldownUntilMs: props.actions.approvalsPausedUntil?.() ?? null,
      allInMsat: p.maxMsat,
      spendableSats: props.spendableSats,
      budget: props.budget,
      target: p.kind === 'invoice' ? INVOICE_PAYMENTS_TARGET : KEYSEND_PAYMENTS_TARGET,
      nowMs: props.now,
      invoiceOk: p.kind !== 'invoice' || (inv !== null && inv.amount_msat === p.msat && inv.expires_at_ms > props.now),
      oneApproval: way() === 'one_approval',
      bill: p.kind === 'invoice' ? inv : null,
      homeNetwork: props.homeNetwork ?? null,
      ownLightningKey: props.ownLightningKey ?? null,
    });
  };
  // Not ready and an unknown result already have their own line below.
  const precheckLine = () => { const p = precheck(); return p && p.code !== 'not_ready' ? p : null; };
  const ready = () => !props.moneyBlocked && !props.hold && !windowClosed() && way() !== 'cannot' && !busy() && planned() !== null && precheck() === null;
  // Closed window: the same button is the one tap that asks for it; the review comes after.
  const needsApproval = () => !props.moneyBlocked && windowClosed();
  const approvable = () => needsApproval() && !busy() && planned() !== null && precheckLine() === null && props.spend?.state !== 'pending' && props.spend?.state !== 'unavailable';
  const buttonLabel = () => {
    if (!needsApproval()) return t('extraReview');
    if (props.spend?.state === 'pending') return t('uiWaitingForApproval');
    if (props.spend?.state === 'unavailable') return t('uiSpendingUnavailable');
    return t('uiApproveSpending');
  };

  const openReview = async (e: Event) => {
    e.preventDefault();
    if (approvable()) {
      setBusy(true);
      await props.actions.approve();
      setBusy(false);
      return;
    }
    if (!ready()) return;
    setReview(planned());
  };
  const confirm = async () => {
    const rv = review();
    if (!rv || props.moneyBlocked || props.hold || busy() || windowClosed() || way() === 'cannot' || precheck() !== null) return;
    // The route it went by, read now: clearing the form below would read it as a plain window.
    const path = way();
    // Consumed at dispatch: one review pays at most once.
    setReview(null);
    setBusy(true);
    const r = await (rv.kind === 'invoice' ? props.actions.pay(rv.bolt11, rv.msat, rv.maxMsat) : props.actions.keysend(rv.pubkey, rv.msat, rv.memo, rv.maxMsat));
    setBusy(false);
    if (r.ok) {
      setTo('');
      setMemo('');
      setAmount('');
      // After the edits above, which clear any earlier result.
      const receipt = r.value;
      if (receipt.status === 'settled') {
        const knownFee = receipt.fee_paid_msat !== undefined && Number.isSafeInteger(receipt.fee_paid_msat) && receipt.fee_paid_msat >= 0;
        setResult({ ok: true, settledMsat: receipt.amount_msat, text: knownFee ? t('extraNetworkFee', fmtAmount(receipt.fee_paid_msat!, 'up')) : t('extraNetworkFeeUnknown') });
      } else {
        setResult({ ok: receipt.status !== 'failed', text: receipt.status === 'failed' ? t('extraPaymentFailed') : path === 'one_approval' ? t('payInFlight') : t('extraPaymentInProgressSettlementIsNotConfirmedYet') });
      }
    } else {
      setResult({ ok: false, text: r.error.message });
    }
  };

  const hint = (): string | null => {
    const r = recipient();
    if (r.kind === 'onchain') return props.actions.oneMac?.() === true ? t('payOnchainCannotYet') : t('extraSendingOnChainIsAnOwnerActionAt');
    if (r.kind === 'invoice' && way() === 'cannot') return props.actions.payCannotText?.() ?? t('payCannotYet');
    if (r.kind === 'node' && way() === 'cannot') return t('payDirectCannotYet');
    if (r.kind === 'unknown' && to().trim()) return t('extraThatIsNotALightningInvoiceOrA');
    if (r.kind === 'invoice' && !read() && !readError()) return t('extraReadingTheInvoice');
    return null;
  };

  createEffect(() => {
    if (!props.phone) return;
    // A scan under way is what Back ends: the camera stops, and the page stays.
    // While a payment is out the page stays too: its answer, a refusal included, is told here and nowhere else.
    props.onStep?.(() => { if (scanning()) { stopScan(); return true; } if (busy()) { setWaitSaid(true); return true; } if (!review()) return false; setReview(null); return true; });
    onCleanup(() => props.onStep?.(null));
  });
  createEffect(on(() => review() !== null, () => props.onShown?.(), { defer: true }));
  const [scanError, setScanError] = createSignal<string | null>(null);
  /** Back was pressed while a payment is out: one line says why the page stays. */
  const [waitSaid, setWaitSaid] = createSignal(false);
  createEffect(() => { const out = busy(); props.onBusy?.(out); if (!out) setWaitSaid(false); });
  onCleanup(() => props.onBusy?.(false));
  /** Another bill is another amount: a phone's page has no amount field of its own beside a bill. */
  const takeBill = (text: string) => {
    setScanError(null); setAmount('');
    // The very same bill again is read again: the sum it asks for was just taken away with the field's.
    if (to() === text) setTo('');
    setTo(text);
  };
  /** While a code is scanned the camera shows under the page, with its way out over it (the scanner's own). Back ends it too. */
  const [scanning, setScanning] = createSignal(false);
  const [cameraOff, setCameraOff] = createSignal(false);
  const stopScan = () => { if (scanning()) void props.onCancelScan?.().catch(() => {}); };
  const scan = async () => {
    if (scanning() || busy()) return;
    setScanError(null); setCameraOff(false); setScanning(true);
    // Called off is no fault: nothing is said. A camera that was refused is said as that, with the way to turn it on.
    try { takeBill(await props.onScan!()); } catch (e) { if ((e as { kind?: unknown } | null)?.kind === 'camera') setCameraOff(true); else if (!scanCancelled(e)) setScanError(t('sendScanFailed')); } finally { setScanning(false); }
  };
  // The page is left: so is the scan.
  onCleanup(stopScan);
  const notes = () => <>
    <Show when={precheckLine()}>{(p) => <p class="err-note" role="status" data-send-precheck={p().code}>{p().line}</p>}</Show>
    <Show when={props.moneyBlocked}><p class="phone-pay-say" role="status" data-send-blocked>{t('extraPaymentsAreNotReadyYet')}</p></Show>
    <Show when={!props.moneyBlocked && props.hold}><p class="phone-pay-say" role="status" data-send-hold>{props.hold}</p></Show>
  </>;
  /** On a phone: the bill, then what it is and what it costs at most, and one press that pays it. */
  const phonePage = () => (
    <section class="phone-pay" data-wallet-send>
      <TestMoneyMark />
      <Show when={review()} fallback={
        <form class="phone-pay-form" onSubmit={(e) => void openReview(e)}>
          {/* While one bill is out no other is put in: its answer would land under the wrong bill, or wipe it. */}
          <textarea data-send-to rows={3} placeholder={t('sendPasteBill')} value={to()} disabled={busy()} onInput={(e) => takeBill(e.currentTarget.value)} aria-label={t('sendPasteBill')} autocomplete="off" autocapitalize="off" spellcheck={false} />
          <Show when={props.onScan}><button type="button" class="phone-pay-scan" data-send-scan disabled={busy()} onClick={() => void scan()}>{t('sendScanBill')}</button></Show>
          <Show when={scanError()}>{(e) => <p class="phone-pay-say" role="status" data-send-scan-error>{e()}</p>}</Show>
          <Show when={cameraOff()}><p class="phone-pay-say" role="status" data-send-camera-off>{t('sendCameraOff')}</p>
            <Show when={props.onAppSettings}><button type="button" class="phone-pay-scan" data-send-camera-settings onClick={() => void props.onAppSettings!().catch(() => {})}>{t('caOpenSettings')}</button></Show></Show>
          {/* Not a bill but a payment address of someone's box: it names no amount, so that is asked for here. */}
          <Show when={recipient().kind === 'node' && way() !== 'cannot'}>
            <AmountInput data="data-send-amount" label={t('extraAmountToSend')} value={amount()} onInput={setAmount} cleared={amountCleared()} />
            <input data-send-memo placeholder={t('uiNoteOptional')} value={memo()} onInput={(e) => setMemo(e.currentTarget.value)} aria-label={t('uiNote')} />
          </Show>
          <Show when={hint()}>{(h) => <p class="phone-pay-say" role="status" data-send-hint>{recipient().kind === 'unknown' ? t('sendNotABill') : h()}</p>}</Show>
          <Show when={readError()}>{(e) => <div data-send-error><SoftError message={e()} /></div>}</Show>
          {/* What the bill asks for stands here too when it cannot be paid: the reason under it is about that sum. */}
          <Show when={read()}>{(inv) => <p class="phone-pay-bill" data-send-invoice={inv().amount_msat}><strong>{t('sendBillFor', fmtAmount(inv().amount_msat, 'up'))}</strong>
            <Show when={inv().description?.trim()}>{(d) => <span>{t('sendBillSays', d())}</span>}</Show></p>}</Show>
          {notes()}
          <Show when={!props.moneyBlocked && windowClosed()}>
            <p class="phone-pay-say" data-send-window>{t('extraPaymentsNeedYourTenMinuteApprovalAtYour')}</p>
            {props.spendGate}
          </Show>
          <div class="phone-pay-foot">
            <button type="submit" class="phone-wide" data-send-review disabled={!ready() && !approvable()}>{needsApproval() ? buttonLabel() : t('sendNext')}</button>
          </div>
        </form>
      }>
        {(rv) => {
          const bill = () => rv().kind === 'invoice';
          const key = () => shortPayee(bill() ? (rv() as { payee: string }).payee : (rv() as { pubkey: string }).pubkey);
          const words = () => (bill() ? (rv() as { description?: string | null }).description?.trim() : (rv() as { memo: string }).memo.trim()) || null;
          return <div class="phone-pay-form" data-wallet-review data-review-msat={rv().msat} data-review-max-msat={rv().maxMsat}>
            <p class="phone-figure" data-review-amount><span>{sats(rv().msat, 'up')}</span><small>{satUnit(rv().msat, 'up')}</small></p>
            <p class="phone-pay-say" data-review-fee>{t('sendFeeAtMost', fmtAmount(routingFee(rv().msat), 'up'))}</p>
            <div class="phone-group phone-pay-facts">
              <div class="phone-row says tall"><span class="phone-pay-pair"><span>{t('sendTo')}</span><strong data-review-payee data-payee={bill() ? 'unknown' : 'direct'}>{bill() ? t('sendUnknownPayee') : key()}</strong></span>
                <span>{t('sendCannotSee')}</span>
                <Show when={words()}>{(d) => <span class="muted" data-review-description={bill() ? '' : undefined} data-review-note={bill() ? undefined : ''}>{bill() ? t('sendBillSays', d()) : d()}</span>}</Show></div>
              <div class="phone-row says tall"><span class="phone-pay-pair"><span>{t('sendFrom')}</span><span>{t('sendYourWallet')}</span></span>
                <Show when={typeof props.spendableSats === 'number'}><span class="muted end">{t('sendCanUseNow', satsWhole(props.spendableSats as number))}</span></Show></div>
              <details class="phone-pay-more" data-review-technical><summary class="phone-row">{t('phoneTechnical')}<i class="phone-chevron" aria-hidden="true" /></summary>
                <p>{bill() ? t('payeeNoName', key()) : t('payeeDirect', key())}</p>
                <p>{t('uiTotalAtMost')}: <span data-review-total>{fmtAmount(rv().maxMsat, 'up')}</span></p></details>
            </div>
            <div class="phone-pay-foot">
              {notes()}
              <p class="phone-pay-say" data-review-no-take-back>{t('sendNoUndo')}</p>
              <button type="button" class="phone-wide money" data-wallet-confirm disabled={busy() || props.moneyBlocked || !!props.hold || windowClosed() || precheck() !== null} onClick={() => void confirm()}>{t('sendPayAtMost', fmtAmount(rv().maxMsat, 'up'))}</button>
            </div>
          </div>;
        }}
      </Show>
      <Show when={busy()}><p class="phone-pay-say" role="status" data-send-paying>{t('uiPaying')}</p></Show>
      <Show when={busy() && waitSaid()}><p class="phone-pay-say" role="status" data-send-wait>{t('sendWaitHere')}</p></Show>
      {outcome()}
    </section>
  );
  const outcome = () => (
      <Show when={result()}>
        {(r) => <div data-send-result={r().ok ? 'ok' : 'failed'}>
          <Show when={r().settledMsat !== undefined}><SettledPayment direction="sent" msat={r().settledMsat!} /></Show>
          <p class={r().ok ? 'hint' : 'err-note'} role="status">{plainLine(r().text)}</p>
          <NodeText message={r().text} />
        </div>}
      </Show>
  );

  return (<Show when={!props.phone} fallback={phonePage()}>
    <section class="wallet-panel wallet-send" data-wallet-send>
      <TestMoneyMark />
      <Show
        when={review()}
        fallback={
          <form class="wallet-form" onSubmit={(e) => void openReview(e)}>
            <AmountInput data="data-send-amount" label={t('extraAmountToSend')} value={amount()} onInput={setAmount} cleared={amountCleared()} />
            <textarea data-send-to rows={2} placeholder={t('extraPasteALightningInvoiceOrANodeID')} value={to()} onInput={(e) => setTo(e.currentTarget.value)} aria-label={t('extraSendTo')} />
            <Show when={recipient().kind === 'node'}>
              <input data-send-memo placeholder={t('uiNoteOptional')} value={memo()} onInput={(e) => setMemo(e.currentTarget.value)} aria-label={t('uiNote')} />
            </Show>
            <Show when={hint()}>{(h) => <p class="hint" data-send-hint>{h()}</p>}</Show>
            <Show when={readError()}>{(e) => <div data-send-error><SoftError message={e()} /></div>}</Show>
            <Show when={read()}>
              {(inv) => (
                <p class="hint" data-send-invoice={inv().amount_msat}>
                  {t('uiInvoiceFor')} {fmtAmount(inv().amount_msat, 'up')} {t('extraToNode')} {shortPayee(inv().payee)}
                  {inv().description?.trim() ? ` · ${payeeWrites(inv().description!)}` : ''}
                </p>
              )}
            </Show>
            <Show when={mismatch()}>
              {(m) => (
                <p class="err-note" data-send-mismatch>
                  {t('extraThisInvoiceAsksFor')} {fmtAmount(m(), 'up')}{t('extraNotTheAmountAbove')}{' '}
                  <button type="button" class="link" data-send-use-invoice onClick={() => setAmount(amountText(m(), denom()))}>{t('extraUse')} {fmtAmount(m(), 'up')}</button>
                </p>
              )}
            </Show>
            <div class="composer-bar">
              <div class="cost" data-cost>
                <span class="label">{t('uiTotalAtMost')}</span>
                <Show when={msat() !== null} fallback={<span class="sats">…</span>}>
                  <span class="sats" data-cost-msat={allIn(msat()!)}>{sats(allIn(msat()!), 'up')}<span class="unit">{satUnit(allIn(msat()!), 'up')}</span></span>
                </Show>
                <span class="basis">{t('extraTheAmountAndANetworkFeeOfAt')} {fmtAmount(routingFee(msat() ?? 0), 'up')}</span>
              </div>
              <button type="submit" class="primary soft money" data-send-review disabled={!ready() && !approvable()}>{buttonLabel()}</button>
            </div>
            <Show when={precheckLine()}>{(p) => <p class="err-note" role="status" data-send-precheck={p().code}>{p().line}</p>}</Show>
            <Show when={props.moneyBlocked}><p class="hint" data-send-blocked>{t('extraPaymentsAreNotReadyYet')}</p></Show>
            <Show when={!props.moneyBlocked && props.hold}><p class="hint" data-send-hold>{props.hold}</p></Show>
            <Show when={!props.moneyBlocked && windowClosed()}>
              <p class="hint" data-send-window>{t('extraPaymentsNeedYourTenMinuteApprovalAtYour')}</p>
              {props.spendGate}
            </Show>
          </form>
        }
      >
        {(rv) => (
          <div class="pay-review" data-wallet-review data-review-msat={rv().msat} data-review-max-msat={rv().maxMsat}>
            <p class="pay-review-title">{rv().kind === 'invoice' ? t('uiPayThisLightningInvoice') : t('uiPayALightningNodeDirectly')}</p>
            {/* Named as the chat's review and the Touch ID text name it: no contact here, so the key, in the host's short form. */}
            <p class="hint" data-review-payee data-payee={rv().kind === 'invoice' ? 'unknown' : 'direct'}>
              {rv().kind === 'invoice' ? t('payeeNoName', shortPayee((rv() as { payee: string }).payee)) : t('payeeDirect', shortPayee((rv() as { pubkey: string }).pubkey))}
            </p>
            <Show when={rv().kind === 'invoice' && (rv() as { description?: string | null }).description?.trim()}>
              {(d) => <p class="hint" data-review-description>{payeeWrites(d())}</p>}
            </Show>
            <TestMoneyMark />
            <dl>
              <dt>{t('uiAmount')}</dt>
              <dd data-review-amount>{fmtAmount(rv().msat, 'up')}</dd>
              <dt>{t('uiNetworkFee')}</dt>
              <dd data-review-fee>{t('uiUpTo178')} {fmtAmount(routingFee(rv().msat), 'up')}</dd>
              <dt>{t('uiTotalAtMost')}</dt>
              {/* The cap in the request, rounded up: never the sum of the rounded parts above. */}
              <dd data-review-total>{fmtAmount(rv().maxMsat, 'up')}</dd>
              <Show when={rv().kind === 'keysend' && (rv() as { memo: string }).memo.trim()}>
                <dt>{t('uiNote')}</dt>
                <dd data-review-note>{(rv() as { memo: string }).memo.trim()}</dd>
              </Show>
            </dl>
            {/* Said once, quietly: a payment cannot be pulled back. */}
            <p class="hint" data-review-no-take-back>{t('payNoTakeBack')}</p>
            <Show when={precheckLine()}>{(p) => <p class="err-note" role="status" data-send-precheck={p().code}>{p().line}</p>}</Show>
            <div class="composer-bar">
              <button type="button" class="link" data-review-back disabled={busy()} onClick={() => setReview(null)}>{t('uiBack')}</button>
              <span class="basis">{t('uiYouPayTheRealFeeNeverAboveThis')}</span>
              <button type="button" class="primary soft money" data-wallet-confirm disabled={busy() || props.moneyBlocked || !!props.hold || windowClosed() || precheck() !== null} onClick={() => void confirm()}>
                {t('uiConfirmAndPay')}
              </button>
            </div>
          </div>
        )}
      </Show>
      <Show when={busy()}><p class="hint" data-send-paying>{t('uiPaying')}</p></Show>
      {outcome()}
    </section>
  </Show>);
}
