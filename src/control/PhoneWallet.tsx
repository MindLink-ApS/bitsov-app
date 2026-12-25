import { createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import { copyPlainText } from '../assistant/copy';
import { t } from '../i18n';
import { amount, clock, dayWord, day, satUnit, sats, satsWhole, seenAt } from './format';
import { avatarHue, Group, PhoneBar, PhoneTitle, Row } from './phoneParts';
import { SoftError } from './SoftError';
import { TestMoneyFirst, TestMoneyMark } from './testMoney';
import { initials } from './trackPreview';
import { activityLabel, loggedActivity, moneyMoved, onchainMore, sameBox, spendNow, waitingMoney, type Activity, type Gathered, type LoggedActivity, type SpendNow } from './wallet';
import type { WalletOverview } from './types';
import type { WalletSeen } from './walletSeen';

/** How many movements stand on the wallet's first page. */
export const RECENT = 4;

/** One figure and what it is, or words where the figure is not known: unknown is never 0. */
export function WalletFigure(props: {
  wallet: WalletOverview | null; ownId: string; error?: string; waiting?: boolean; blocked: boolean;
  /** This app holds its paid sends until a result is known: nothing can be spent, so no figure says it can. */
  held?: boolean;
  /** Some payment's result is not known: the figure can still change. */
  open?: boolean;
  /** Set while the box is away: when `wallet` was read. */
  seenAt?: number | null;
  onReconnect?: () => void | Promise<void>;
  /** What could be used when it was last read with no payment open, and what the open ones can take at most. */
  before?: WalletSeen | null; openMsat?: number | null;
  /** Opens the parts of what is waiting or held back. */
  onWaiting?: () => void;
}) {
  /** While a payment's result is not known: the figure from before it, and how much of it may be gone. Both must be known. */
  const maybe = () => (props.held && !props.waiting && !props.seenAt && props.before && props.openMsat ? { sats: props.before.sats, msat: props.openMsat } : null);
  const now = (): SpendNow => (props.waiting || props.held || props.seenAt ? null : spendNow(props.wallet, props.blocked || !!props.error, props.ownId));
  /** The box is away: the figure as last read, with its time, never as what can be used now. */
  const stored = () => {
    const n = props.seenAt && !props.held && !props.waiting ? spendNow(props.wallet, false, props.ownId) : null;
    return typeof n === 'number' ? n : null;
  };
  const words = () => props.waiting ? t('moneyNotReady') : props.held ? t('walletSpendHeld') : now() === 'connecting' ? t('walletConnecting') : t('walletSpendUnknown');
  const figure = (n: number) => <span class="phone-figure"><span>{sats(n * 1000, 'down')}</span><small>{satUnit(n * 1000, 'down')}</small></span>;
  const more = () => (props.seenAt ? null : onchainMore(props.wallet, props.blocked || !!props.error));
  return <section class="phone-balance" data-wallet-balance>
    <Show when={typeof now() === 'number'} fallback={
      <Show when={maybe()} fallback={<Show when={stored() !== null} fallback={
        <Show when={!props.error || props.held || props.waiting} fallback={<SoftError message={props.error!} data="wallet-read" onReconnect={props.onReconnect} />}>
          <p class="phone-balance-words" role="status" data-money-not-ready={props.waiting ? '' : undefined} data-wallet-spend-held={props.held && !props.waiting ? '' : undefined}
            data-wallet-spend-connecting={now() === 'connecting' ? '' : undefined} data-wallet-spend-unknown={!props.waiting && !props.held && now() === null ? '' : undefined}>{words()}</p>
        </Show>}>
        <p class="stored" data-wallet-spend-stored={stored()!}>{figure(stored()!)}<span class="phone-balance-say" data-wallet-seen-at>{seenAt(props.seenAt!)}</span></p>
      </Show>}>{(m) => <p class="stored" data-wallet-spend-before={m().sats}>{figure(m().sats)}<span class="phone-balance-say ink" data-wallet-may-be-gone={m().msat}>{t('walletMayBeGone', amount(m().msat, 'up'))}</span></p>}
      </Show>}>
      <p data-wallet-spend-now={now() as number}>{figure(now() as number)}<span class="phone-balance-say">{t('walletUseNow')}</span></p>
      <Show when={props.open}><p class="phone-balance-say" data-wallet-spend-may-change>{t('walletSpendableMayChange')}</p></Show>
    </Show>
    <Show when={more()}>{(m) => <p class="phone-balance-say" data-wallet-onchain-more={m()}>{m() === 1 ? t('walletOnchainMoreOne') : t('walletOnchainMore', satsWhole(m()))}</p>}</Show>
    {/* One quiet line when the box holds money that cannot be used now; its parts are one press away. */}
    <Show when={props.onWaiting && !props.seenAt && waitingMoney(props.wallet, props.blocked || !!props.error).length > 0}>
      <button type="button" class="phone-balance-more" data-wallet-waiting-line onClick={() => props.onWaiting!()}>{t('walletWaitingLine')}</button>
    </Show>
    <TestMoneyMark /><TestMoneyFirst />
  </section>;
}

/** What is waiting or held back, part by part, in the box's own figures. While the box is away it says that instead. */
export function WaitingMoney(props: { wallet: WalletOverview | null; blocked: boolean }) {
  const name = { pending: 'walletWaitingChain', closing: 'walletWaitingClosing', reserve: 'walletWaitingReserve', channel: 'walletWaitingChannel' } as const;
  const parts = () => waitingMoney(props.wallet, props.blocked);
  return <section data-wallet-waiting>
    <TestMoneyMark />
    <Show when={!props.blocked} fallback={<p class="phone-note" role="status" data-waiting-away>{t('walletWaitingAway')}</p>}>
      <ul class="phone-group phone-waiting">
        <For each={parts()}>{(p) => <li data-waiting={p.what}><span>{t(name[p.what])}</span><strong>{amount(p.sats * 1000, 'down')}</strong></li>}</For>
      </ul>
      <Show when={parts().length > 1}><p class="phone-note" data-waiting-overlap>{t('walletWaitingNotSum')}</p></Show>
    </Show>
  </section>;
}

/** The two things to do with money. Neither can be done while the box is away, and nothing can be sent while a result is not known. */
export function WalletButtons(props: { away: boolean; held?: boolean; onSend: () => void; onReceive: () => void }) {
  return <div class="phone-pair">
    <button type="button" class="phone-wide soft-fill" data-wallet-go="send" disabled={props.away || props.held} onClick={() => props.onSend()}>{t('walletSendMoney')}</button>
    <button type="button" class="phone-wide" data-wallet-go="receive" disabled={props.away} onClick={() => props.onReceive()}>{t('walletGetMoney')}</button>
  </div>;
}

const when = (at: number, now: number) => (day(at) === day(now) ? clock(at) : dayWord(at, now));

/** The newest movements, gathered per person and day; what is not settled says so and is never drawn as paid. */
export function RecentMoney(props: {
  rows: Gathered[]; now: number; nameOf: (id: string) => string; status: (a: Activity) => string | null; amount: (a: Activity) => JSX.Element;
  incomplete: boolean; onAll: () => void;
}) {
  const what = (g: Gathered): string => {
    if (g.item) return [g.who ? activityLabel(g.item) : null, props.status(g.item)].filter(Boolean).join(' · ');
    if (g.what === 'calls') return t('movedCalls');
    const n = g.count, out = g.direction === 'out';
    return n === null ? t(out ? 'movedSent' : 'movedGot') : n === 1 ? t(out ? 'movedSentOne' : 'movedGotOne') : t(out ? 'movedSentMany' : 'movedGotMany', n);
  };
  return <Show when={props.rows.length || props.incomplete}>
    <section class="phone-recent" data-wallet-recent>
      <header><h2 class="phone-heading">{t('walletRecent')}</h2>
        <button type="button" data-wallet-all onClick={() => props.onAll()}>{t('walletSeeAll')}</button></header>
      <Show when={props.incomplete}><p class="phone-note" role="status" data-activity-incomplete>{t('caActivityNotComplete')}</p></Show>
      <ul>
        <For each={props.rows}>{(g) => <li data-moved={g.what} data-moved-dir={g.direction} data-activity-id={g.id}>
          <Show when={g.who} fallback={<span class="chat-avatar bill" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4zM9 8h6M9 12h6" /></svg></span>}>
            {(who) => <span class="chat-avatar" style={{ '--hue': avatarHue(who()) }} aria-hidden="true">{initials(props.nameOf(who()).replace(/^~/, ''))}</span>}
          </Show>
          <span class="phone-recent-what"><strong>{g.who ? props.nameOf(g.who) : activityLabel(g.item!)}</strong><Show when={what(g)}>{(w) => <span>{w()}</span>}</Show></span>
          <span class="phone-recent-money"><strong classList={{ 'not-moved': !!g.item && !moneyMoved(g.item) }}>{g.item ? props.amount(g.item) : g.msat === null ? '' : `${g.direction === 'in' ? '+' : '−'}${amount(g.msat, g.direction === 'in' ? 'down' : 'up')}`}</strong>
            <span>{g.plusFee && g.msat !== null ? `${t('movedPlusFee')} · ` : ''}{when(g.at, props.now)}</span></span>
        </li>}</For>
      </ul>
    </section>
  </Show>;
}

/**
 * A payment whose result is not known and that can still be asked about, or a request still open: neither is money
 * that moved. A payment its box cannot tell the end of, or that keeps nothing to ask by, is in the list instead.
 */
export const notDone = (a: Activity, now: number): boolean => {
  const l = a as LoggedActivity;
  return a.kind === 'payment' ? a.status !== 'settled' && a.status !== 'failed' && !l.untold && (!!l.pendingId || !!l.bolt11)
    : a.kind === 'invoice' && a.status === 'waiting' && (l.expiresAt ?? 0) > now;
};

/** What the box answered when a payment beside it was asked about again. */
export type AskAnswer = 'ended' | 'untold' | 'open' | 'none';
const ASKED = { untold: 'notDoneUntold', open: 'notDoneNoResult', none: 'notDoneNoAnswer' } as const;

/** The press that asks the box again about one payment whose result is not known. What it answered is said by the list. */
function AskAgain(props: { onAsk: () => Promise<AskAnswer>; onSaid: (a: AskAnswer) => void }) {
  const [busy, setBusy] = createSignal(false);
  const ask = async () => {
    if (busy()) return;
    setBusy(true);
    let said: AskAnswer = 'none';
    try { said = await props.onAsk(); } catch { /* no answer */ } finally { setBusy(false); props.onSaid(said); }
  };
  return <div class="phone-not-done-check">
    <button type="button" data-not-done-check disabled={busy()} onClick={() => void ask()}>{t('uiCheckPendingResult390')}</button>
  </div>;
}

/**
 * What is not done yet, above what moved. A payment is said as one that may be paid only when its own line in the
 * box's book is open or it is the one this app holds (`maybe`); every other one says that its result is not known,
 * with a press that asks the box again. While this app holds a payment that no listed row is, a card says so.
 * The check itself stays on the page, so its answer is not lost at the moment it is final, and so does what the
 * last press was answered, also when its row has left for the list.
 */
export function NotDone(props: { items: Activity[]; now: number; held: boolean; unread: (a: Activity) => string | null; check: JSX.Element; open: boolean; maybe: (a: Activity) => boolean; onAsk?: (id: string) => Promise<AskAnswer> }) {
  const at = (ms: number) => t('notDoneAt', dayWord(ms, props.now), clock(ms));
  const [said, setSaid] = createSignal<AskAnswer | null>(null);
  const payments = () => props.items.filter((a) => a.kind === 'payment');
  const told = () => { const s = said(); return s === null || s === 'ended' ? null : s; };
  const shown = () => props.items.length > 0 || props.open || told() !== null;
  return <section class="phone-not-done" data-wallet-not-done={shown() ? '' : undefined}>
      <Show when={shown()}><h2 class="phone-heading">{t('notDone')}</h2></Show>
      <For each={payments()}>{(a) => <><div class="phone-group phone-not-done-card" data-not-done={a.id}>
        <p><strong>{a.msat === null ? activityLabel(a) : t(a.label === 'Paid an invoice' ? 'sendBillFor' : 'notDonePayment', amount(a.msat, 'up'))}</strong><span>{at(a.at)}</span></p>
        <Show when={props.maybe(a)} fallback={<p><strong data-not-done-unknown>{t('notDoneUnknown')}</strong></p>}>
          <p><strong class="warn">{t('notDoneMaybe')}</strong>{t('notDoneNotAgain')}</p>
        </Show>
      </div>
      {/* A card that says maybe paid while the box holds it open has the check beside it; every other one asks again. */}
      <Show when={!(props.maybe(a) && props.open) && props.onAsk}><AskAgain onAsk={() => props.onAsk!(a.id)} onSaid={setSaid} /></Show></>}</For>
      <Show when={props.held && !payments().some((a) => props.maybe(a))}><div class="phone-group phone-not-done-card" data-not-done="some">
        <p><strong>{t('notDoneSome')}</strong></p>
        <p><strong class="warn">{t('notDoneMaybe')}</strong>{t('notDoneNotAgain')}</p>
      </div></Show>
      <Show when={told()}>{(w) => <p class="phone-note" role="status" data-not-done-said>{t(ASKED[w()])}</p>}</Show>
      <Show when={props.open && props.held}><p class="phone-note">{t('notDoneHeld')}</p></Show>
      <div class="phone-not-done-check">{props.check}</div>
      <For each={props.items.filter((a) => a.kind === 'invoice')}>{(a) => <p class="phone-not-done-ask" data-not-done={a.id}>
        <strong>{t('notDoneAsked', a.msat === null ? '' : amount(a.msat, 'down'))}</strong>
        <span>{props.unread(a) ?? t('notDoneUntil', clock((a as LoggedActivity).expiresAt!))}</span></p>}</For>
  </section>;
}

/**
 * The wallet of a phone that started while its box is away: the last figure with its time, nothing to send or get,
 * and the page for a box that has stopped. A payment of that box logged here whose result is not known, or that
 * left after the figure was read, makes the figure untrue: it is not shown then, as on the live page.
 */
export function StoredWallet(props: { seen: WalletSeen; box: string | null; link: JSX.Element; onBroken: () => void }) {
  const mine = () => (props.box ? loggedActivity().filter((a) => a.kind === 'payment' && !a.twin && sameBox(a.box, props.box!)) : []);
  const open = () => mine().filter((a) => a.status !== 'settled' && a.status !== 'failed');
  const after = () => mine().some((a) => a.status === 'settled' && a.at > props.seen.at);
  return <section class="phone-page phone-stored-wallet" data-phone-stored-wallet>
    <PhoneTitle title={t('uiWallet')} link={props.link} />
    <section class="phone-balance">
      <Show when={!open().length} fallback={<p class="phone-balance-words" role="status" data-wallet-spend-held>{t('walletSpendHeld')}</p>}>
        <Show when={!after()} fallback={<p class="phone-balance-words" role="status" data-wallet-stored-stale>{t('walletStoredStale')}</p>}>
          <p class="stored" data-wallet-spend-stored={props.seen.sats}>
            <span class="phone-figure"><span>{sats(props.seen.sats * 1000, 'down')}</span><small>{satUnit(props.seen.sats * 1000, 'down')}</small></span>
            <span class="phone-balance-say" data-wallet-seen-at>{seenAt(props.seen.at)}</span></p>
        </Show>
      </Show>
    </section>
    <Show when={open().length}><section class="phone-not-done">
      <For each={open().slice(0, 5)}>{(a) => <div class="phone-group phone-not-done-card" data-not-done={a.id}>
        <p><strong>{a.msat === null ? activityLabel(a) : t(a.label === 'Paid an invoice' ? 'sendBillFor' : 'notDonePayment', amount(a.msat, 'up'))}</strong></p>
        <p><strong data-not-done-unknown>{t('notDoneUnknown')}</strong></p>
      </div>}</For>
    </section></Show>
    <WalletButtons away onSend={() => {}} onReceive={() => {}} />
    <BrokenRow onOpen={props.onBroken} />
  </section>;
}

/** The way to the page about a box that has stopped. It needs nothing from the box, so it also stands where the box is away. */
export function BrokenRow(props: { onOpen: () => void }) {
  return <Group><Row name="wallet-broken" label={t('walletIfBoxBreaks')} onOpen={() => props.onOpen()} /></Group>;
}

/** That page, for a phone that started while its box is away. */
export function StoredBroken(props: { onBack: () => void }) {
  return <section class="phone-page phone-stored-wallet" data-phone-stored-broken>
    <PhoneBar title={t('walletIfBoxBreaks')} route="wallet" onBack={() => props.onBack()} />
    <IfBoxBreaks />
  </section>;
}

/** Whether the saved words alone would bring everything back. Money in channels, also in one that is closing or in dispute, does not come back that way; unknown says nothing. */
export const wordsMissSome = (w: WalletOverview | null) => (w?.channels.length ?? 0) > 0 || (w?.closing_sats ?? 0) > 0 || (w?.contested_sats ?? 0) > 0;

export function WalletRows(props: { wallet: WalletOverview | null; onLimits: () => void; onBroken: () => void }) {
  return <Group>
    <Row name="wallet-limits" label={t('youLimits')} onOpen={() => props.onLimits()} />
    <Row name="wallet-broken" label={t('walletIfBoxBreaks')} small={wordsMissSome(props.wallet) ? t('walletWordsNotAll') : null} onOpen={() => props.onBroken()} />
  </Group>;
}

/**
 * For someone whose box has just stopped: what to do first, what the saved words bring back, and what they do not.
 * Nothing is promised that the account of the box's recovery kept in this repository does not hold: it names no
 * time, and no other way to channel money than the box at the other end.
 */
export function IfBoxBreaks() {
  return <div class="phone-guide" data-if-box-breaks>
    <ol>
      <For each={['brokenFirst1', 'brokenFirst2', 'brokenFirst3', 'brokenFirst4'] as const}>{(k) => <li>{t(k)}</li>}</For>
    </ol>
    <h2>{t('brokenBack')}</h2>
    <p>{t('brokenBackCoins')}</p>
    <h2>{t('brokenNotBack')}</h2>
    <ul>
      <For each={['brokenChannels', 'brokenChannelsLate', 'brokenOwnClose', 'brokenOnTheWay'] as const}>{(k) => <li>{t(k)}</li>}</For>
    </ul>
  </div>;
}

/** Hands a code to someone: through the phone's own sharing where it has one, and as a copy. */
export function ShareCode(props: { text: string }) {
  const [said, setSaid] = createSignal<'copied' | 'failed' | 'unshared' | null>(null);
  let timer: number | undefined;
  onCleanup(() => window.clearTimeout(timer));
  const tell = (what: 'copied' | 'failed' | 'unshared') => { setSaid(what); window.clearTimeout(timer); timer = window.setTimeout(() => setSaid(null), what === 'copied' ? 1500 : 4000); };
  const copy = () => void copyPlainText(props.text).then(() => tell('copied'), () => tell('failed'));
  // Closing the phone's sheet without choosing is not a failure.
  const share = () => void navigator.share({ text: props.text }).catch((e: unknown) => { if ((e as { name?: string })?.name !== 'AbortError') tell('unshared'); });
  const canShare = typeof navigator.share === 'function';
  return <div class="phone-pay-foot">
    <Show when={canShare}><button type="button" class="phone-wide" data-code-share onClick={share}>{t(said() === 'unshared' ? 'getShareFailed' : 'getShareCode')}</button></Show>
    <button type="button" class="phone-wide" classList={{ 'soft-fill': canShare }} data-wallet-copy onClick={copy}>{said() === 'copied' ? t('extraCopied') : said() === 'failed' ? t('getCopyFailed') : t('getCopyCode')}</button>
  </div>;
}
