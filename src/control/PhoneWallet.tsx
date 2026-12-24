import { createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import { copyPlainText } from '../assistant/copy';
import { t } from '../i18n';
import { amount, clock, dayWord, day, satUnit, sats, satsWhole, seenAt } from './format';
import { avatarHue, Group, Row } from './phoneParts';
import { SoftError } from './SoftError';
import { TestMoneyFirst, TestMoneyMark } from './testMoney';
import { initials } from './trackPreview';
import { activityLabel, onchainMore, spendNow, statusWords, type Activity, type SpendNow } from './wallet';
import type { WalletOverview } from './types';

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
}) {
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
      <Show when={stored() !== null} fallback={
        <Show when={!props.error || props.held || props.waiting} fallback={<SoftError message={props.error!} data="wallet-read" onReconnect={props.onReconnect} />}>
          <p class="phone-balance-words" role="status" data-money-not-ready={props.waiting ? '' : undefined} data-wallet-spend-held={props.held && !props.waiting ? '' : undefined}
            data-wallet-spend-connecting={now() === 'connecting' ? '' : undefined} data-wallet-spend-unknown={!props.waiting && !props.held && now() === null ? '' : undefined}>{words()}</p>
        </Show>}>
        <p class="stored" data-wallet-spend-stored={stored()!}>{figure(stored()!)}<span class="phone-balance-say" data-wallet-seen-at>{seenAt(props.seenAt!)}</span></p>
      </Show>}>
      <p data-wallet-spend-now={now() as number}>{figure(now() as number)}<span class="phone-balance-say">{t('walletUseNow')}</span></p>
      <Show when={props.open}><p class="phone-balance-say" data-wallet-spend-may-change>{t('walletSpendableMayChange')}</p></Show>
    </Show>
    <Show when={more()}>{(m) => <p class="phone-balance-say" data-wallet-onchain-more={m()}>{m() === 1 ? t('walletOnchainMoreOne') : t('walletOnchainMore', satsWhole(m()))}</p>}</Show>
    <TestMoneyMark /><TestMoneyFirst />
  </section>;
}

/** The two things to do with money. Neither can be done while the box is away. */
export function WalletButtons(props: { away: boolean; onSend: () => void; onReceive: () => void }) {
  return <div class="phone-pair">
    <button type="button" class="phone-wide soft-fill" data-wallet-go="send" disabled={props.away} onClick={() => props.onSend()}>{t('walletSendMoney')}</button>
    <button type="button" class="phone-wide" data-wallet-go="receive" disabled={props.away} onClick={() => props.onReceive()}>{t('walletGetMoney')}</button>
  </div>;
}

const when = (at: number, now: number) => (day(at) === day(now) ? clock(at) : dayWord(at, now));

/** The newest movements, one line each; what is not settled says so and is never drawn as paid. */
export function RecentMoney(props: {
  rows: Activity[]; now: number; nameOf: (id: string) => string; status: (a: Activity) => string | null; amount: (a: Activity) => JSX.Element;
  incomplete: boolean; onAll: () => void;
}) {
  return <Show when={props.rows.length || props.incomplete}>
    <section class="phone-recent" data-wallet-recent>
      <header><h2 class="phone-heading">{t('walletRecent')}</h2>
        <button type="button" data-wallet-all onClick={() => props.onAll()}>{t('walletSeeAll')}</button></header>
      <Show when={props.incomplete}><p class="phone-note" role="status" data-activity-incomplete>{t('caActivityNotComplete')}</p></Show>
      <ul>
        <For each={props.rows}>{(a) => {
          const words = () => [a.who ? activityLabel(a) : null, props.status(a)].filter(Boolean).join(' · ');
          return <li data-activity={a.kind} data-activity-id={a.id}>
            <Show when={a.who} fallback={<span class="chat-avatar bill" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4zM9 8h6M9 12h6" /></svg></span>}>
              {(who) => <span class="chat-avatar" style={{ '--hue': avatarHue(who()) }} aria-hidden="true">{initials(props.nameOf(who()).replace(/^~/, ''))}</span>}
            </Show>
            <span class="phone-recent-what"><strong>{a.who ? props.nameOf(a.who) : activityLabel(a)}</strong><Show when={words()}><span>{words()}</span></Show></span>
            <span class="phone-recent-money"><strong>{props.amount(a)}</strong><span>{when(a.at, props.now)}</span></span>
          </li>;
        }}</For>
      </ul>
    </section>
  </Show>;
}

/** Whether the saved words alone would bring everything back. Money in channels does not come back that way; unknown says nothing. */
export const wordsMissSome = (w: WalletOverview | null) => (w?.channels.length ?? 0) > 0;

export function WalletRows(props: { wallet: WalletOverview | null; onLimits: () => void; onBroken: () => void }) {
  return <Group>
    <Row name="wallet-limits" label={t('youLimits')} onOpen={() => props.onLimits()} />
    <Row name="wallet-broken" label={t('walletIfBoxBreaks')} small={wordsMissSome(props.wallet) ? t('walletWordsNotAll') : null} onOpen={() => props.onBroken()} />
  </Group>;
}

/**
 * For someone whose box has just stopped: what to do first, what the saved words bring back, and what they do not.
 * Every line is what the box's own recovery guide says; nothing is promised that it does not.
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
