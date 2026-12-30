import { TestMoneyMark } from './testMoney';
import { t as tr } from '../i18n';
// Porch reads (Browse): a contact's profile card or a flat page, fetched by
// this node from theirs. Each read pays once, after one review the owner
// confirms; cards the node already holds open for free and say so.
import { createEffect, createSignal, For, Match, on, onMount, Show, Switch, type JSX } from 'solid-js';
import type { PaymentQuote, Peer, PorchCard, PorchRead, SpendView } from './types';
import type { Source } from './source';
import { amount as fmtAmount, shownTotal, shortId } from './format';
import { asActionError, spendLine } from './state';
import { FrontDoorCardView } from './Discover';
import { SoftError } from './SoftError';
import { cleanText, parseMarkdown, porchPath, PORCH_CARD_PATH, type Block, type Inline } from './porchText';
import { meshSurfOn, parseSurf, surfTarget, SURF_INDEX, SURF_PATH, type SurfBundle } from './surf';

type Props = {
  source: Source;
  now: number;
  peers: Peer[];
  /** This node answers and makes porch reads (`porch_quote_v1`, or legacy `porch_read_v1`). */
  nodeReads: boolean;
  /** The node and contacts have answered, so what is missing is known. */
  known?: boolean;
  /** The last contacts read failed, so the list may be missing contacts. */
  peersFailed?: boolean;
  moneyBlocked: boolean;
  spend: SpendView | null;
  spendGate: JSX.Element;
  nameOf: (id: string) => string;
  /** Mesh surf v0 reader (flag `VITE_MESH_SURF`, off by default). */
  surf?: boolean;
};

type Review = { peer: string; path: string; quote: PaymentQuote };
type Shown = { peer: string; card: PorchCard | null; page: PorchRead | null };
/** One paid surf read: every page, browsed here without paying again. */
type Site = { peer: string; bundle: SurfBundle; paid: number; at: string };

export function PorchPanel(props: Props) {
  const readable = () => props.peers.filter((p) => p.porch === true);
  const offers = (peer: string) => props.nodeReads && readable().some((p) => p.node_id.toLowerCase() === peer.toLowerCase());
  const [quotes, setQuotes] = createSignal<Record<string, PaymentQuote>>({});
  const [unquoted, setUnquoted] = createSignal<Record<string, boolean>>({});
  const [held, setHeld] = createSignal<PorchCard[]>([]);
  const [review, setReview] = createSignal<Review | null>(null);
  const [shown, setShown] = createSignal<Shown | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [other, setOther] = createSignal('');
  const [site, setSite] = createSignal<Site | null>(null);
  const surfOn = () => props.surf ?? meshSurfOn();

  const quoteKey = (peer: string, path: string) => `${peer.toLowerCase()}:${path}`;

  const loadHeld = async () => {
    try {
      setHeld(await props.source.porchCards());
    } catch {
      // Held cards are a convenience; a failed read leaves the list as it was.
    }
  };
  onMount(() => void loadHeld());
  createEffect(
    on(
      () => (props.nodeReads ? readable().map((p) => p.node_id.toLowerCase()) : []),
      (ids) => {
        for (const id of ids) {
          if (quotes()[quoteKey(id, PORCH_CARD_PATH)]) continue;
          props.source.porchQuote(id, PORCH_CARD_PATH).then(
            (q) => setQuotes((all) => ({ ...all, [quoteKey(id, PORCH_CARD_PATH)]: q })),
            () => setUnquoted((all) => ({ ...all, [quoteKey(id, PORCH_CARD_PATH)]: true })),
          );
        }
      },
    ),
  );
  // A review is for one read as quoted; anything that could change it withdraws it.
  createEffect(() => {
    const rv = review();
    if (rv && (props.moneyBlocked || !offers(rv.peer))) setReview(null);
  });

  const cost = (peer: string, path = PORCH_CARD_PATH) => {
    const q = quotes()[quoteKey(peer, path)];
    if (q) return fmtAmount(q.principal_msat, 'up');
    // A card's price is read up front; a page's only when it is tapped, so it has no figure to wait for yet.
    return path !== PORCH_CARD_PATH || unquoted()[quoteKey(peer, path)] ? tr('uiUnknown') : '…';
  };
  const heldFor = (peer: string) => held().find((c) => c.node_id.toLowerCase() === peer.toLowerCase()) ?? null;

  const ask = async (peer: string, path: string) => {
    if (busy()) return;
    setError(null);
    setReview(null);
    setBusy(true);
    try {
      const quote = await props.source.porchQuote(peer, path);
      setQuotes((all) => ({ ...all, [quoteKey(peer, path)]: quote }));
      setReview({ peer: peer.toLowerCase(), path, quote });
    } catch (e) {
      setError(asActionError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    const rv = review();
    if (!rv || busy()) return;
    // One confirm pays one read: the review is gone before the read is sent.
    setReview(null);
    setError(null);
    setBusy(true);
    try {
      const r = await props.source.porchRead(rv.peer, rv.path, rv.quote.total_msat);
      if (r.kind !== 'surf') setSite(null);
      if (r.kind === 'surf') {
        const bundle = parseSurf(r.body);
        if (!bundle) {
          const paid = fmtAmount(r.amount_msat, 'up');
          setError(tr('caSurfUnreadable', paid));
          return;
        }
        setShown(null);
        setSite({ peer: rv.peer, bundle, paid: r.amount_msat, at: SURF_INDEX });
      } else if (r.kind === 'card') {
        setShown({ peer: rv.peer, card: r.card, page: null });
        await loadHeld();
      } else {
        const prior = shown();
        setShown({ peer: rv.peer, card: prior?.peer === rv.peer ? prior.card : heldFor(rv.peer), page: r });
      }
    } catch (e) {
      setError(asActionError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const otherPath = () => (other().trim() ? porchPath(other()) : null);
  const pagesOf = (card: PorchCard | null): string[] => {
    const paths = [card?.site?.index_path, card?.cv?.path].map((p) => (p ? porchPath(p) : null));
    return [...new Set(paths.filter((p): p is string => p !== null && p !== PORCH_CARD_PATH))];
  };

  return (
    <div class="panel porch" data-panel="porch">
      <h2>{tr('uiPorch')}</h2>
      <p class="hint">
        {tr('caReadAContactSProfileCardOrPagesStraight')}</p>
      <Show when={props.known !== false} fallback={<p class="hint" role="status" data-porch-waiting>{tr('caPorchAfterBoxAnswers')}</p>}>
      <Show
        when={props.nodeReads}
        fallback={
          <p class="hint" data-porch-node-off>
            {tr('caYourNodeDoesNotMakePorchReadsYetUpdate')}</p>
        }
      >
        <Show when={props.peersFailed}>
          <p class="err-note" role="status" data-porch-peers-failed>{tr('caCouldNotLoadContacts')}</p>
        </Show>
        <Show
          when={readable().length > 0}
          fallback={
            <Show when={!props.peersFailed}>
              <p class="hint" data-porch-none>
                {tr('caNoConnectedContactOffersPorchReadsRightNowContacts')}</p>
            </Show>
          }
        >
          <ul class="porch-peers" data-porch-peers>
            <For each={readable()}>
              {(p) => (
                <li data-porch-peer={p.node_id.toLowerCase()}>
                  <span class="name">{props.nameOf(p.node_id)}</span>
                  <span class="meta id">{shortId(p.node_id)}</span>
                  <button
                    type="button"
                    class="link"
                    data-porch-open-card
                    disabled={busy() || props.moneyBlocked}
                    onClick={() => void ask(p.node_id, PORCH_CARD_PATH)}
                  >
                    {tr('caOpenProfileCardPagePrice')}{' '}{cost(p.node_id)}
                  </button>
                  <Show when={surfOn()}>
                    <button
                      type="button"
                      class="link"
                      data-surf-visit={p.node_id.toLowerCase()}
                      disabled={busy() || props.moneyBlocked}
                      onClick={() => void ask(p.node_id, SURF_PATH)}
                    >
                      {tr('caSurfVisit')}{' '}{tr('caPagePrice')}{' '}{cost(p.node_id, SURF_PATH)}
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
      </Show>
      <Show when={props.moneyBlocked}>
        <p class="hint" data-porch-blocked>{tr('extraPaymentsAreNotReadyYet')}</p>
      </Show>
      <Show when={!props.moneyBlocked && props.nodeReads && readable().length > 0 && !spendLine(props.spend, props.now).open}>
        <p class="hint" data-porch-window>
          {tr('caAReadUsesThisContactSBudgetOrYour')}</p>
        {props.spendGate}
      </Show>

      <Show when={review()}>
        {(rv) => (
          <div class="pay-review" data-porch-review data-review-msat={rv().quote.principal_msat} data-review-max-msat={rv().quote.total_msat}>
            <p class="pay-review-title" data-porch-review-what>
              {rv().path === PORCH_CARD_PATH ? tr('caReadSProfileCard', props.nameOf(rv().peer))
                : rv().path === SURF_PATH ? tr('caSurfVisitFrom', props.nameOf(rv().peer))
                : tr('caReadFrom', rv().path, props.nameOf(rv().peer))}
            </p>
            <Show when={rv().path === SURF_PATH}>
              <p class="hint" data-surf-one-payment>{tr('caSurfOnePayment')}</p>
            </Show>
            <p class="hint">{tr('caPaidToTheirNodeOnceNothingIsRetriedReading')}</p>
            <TestMoneyMark />
            <dl>
              <dt>{tr('caRead')}</dt>
              <dd data-review-amount>{fmtAmount(rv().quote.principal_msat, 'up')}</dd>
              <dt>{tr('uiNetworkFee')}</dt>
              <dd data-review-fee>{tr('uiUpTo178')}{' '}{fmtAmount(rv().quote.max_routing_fee_msat, 'up')}</dd>
              <dt>{tr('uiTotalAtMost')}</dt>
              <dd data-review-total>{shownTotal(rv().quote.total_msat, [rv().quote.principal_msat, rv().quote.max_routing_fee_msat])}</dd>
            </dl>
            <div class="composer-bar">
              <button type="button" class="link" data-porch-back disabled={busy()} onClick={() => setReview(null)}>{tr('uiBack')}</button>
              <span class="basis">{tr('uiYouPayTheRealFeeNeverAboveThis')}</span>
              <button type="button" class="primary soft money" data-porch-confirm disabled={busy() || props.moneyBlocked} onClick={() => void confirm()}>
                {tr('uiConfirmAndPay')}</button>
            </div>
          </div>
        )}
      </Show>
      <Show when={busy()}>
        <p class="hint" data-porch-busy>{tr('caAskingTheirNode')}</p>
      </Show>
      <Show when={error()}>{(m) => <SoftError message={m()} data="porch-error" />}</Show>

      <Show when={shown()}>
        {(s) => (
          <section class="porch-reader" data-porch-reader={s().peer}>
            <Show when={s().card}>
              {(card) => (
                <>
                  <Show when={card().cached}>
                    <p class="hint" data-porch-cached>
                      {tr('caCachedHeldByYourNodeFromAnEarlierRead')}</p>
                  </Show>
                  <Show when={card().stale}>
                    <p class="hint" data-porch-stale>
                      {tr('caTheirNodeServedAnOlderCardThanTheOne')}</p>
                  </Show>
                  <FrontDoorCardView card={card()} now={props.now} />
                  <Show when={card().cached && offers(s().peer)}>
                    <button type="button" class="link" data-porch-refresh disabled={busy() || props.moneyBlocked} onClick={() => void ask(s().peer, PORCH_CARD_PATH)}>
                      {tr('caRefreshPagePrice')}{' '}{cost(s().peer)}
                    </button>
                  </Show>
                </>
              )}
            </Show>
            <Show when={offers(s().peer)}>
              <div class="porch-pages" data-porch-pages>
                <For each={pagesOf(s().card)}>
                  {(path) => (
                    <button type="button" class="link" data-porch-page-read={path} disabled={busy() || props.moneyBlocked} onClick={() => void ask(s().peer, path)}>
                      {tr('caRead')}{' '}{path}{' '}{tr('caPagePrice')}{' '}{cost(s().peer, path)}
                    </button>
                  )}
                </For>
                <form
                  class="porch-other"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const path = otherPath();
                    if (path) void ask(s().peer, path);
                  }}
                >
                  <input data-porch-path placeholder={tr('caAnotherPageEGNotesMd')} value={other()} onInput={(e) => setOther(e.currentTarget.value)} aria-label={tr('caPage')} />
                  <button type="submit" class="link" data-porch-path-read disabled={busy() || props.moneyBlocked || otherPath() === null}>
                    {tr('caReadPagePrice')}{' '}{cost(s().peer, otherPath() ?? '')}
                  </button>
                </form>
                <Show when={other().trim() && otherPath() === null}>
                  <p class="hint" data-porch-path-hint>{tr('caAPageIsASingleMdOrTxtFile')}</p>
                </Show>
              </div>
            </Show>
            <Show when={s().page}>{(page) => <PorchPageView page={page()} />}</Show>
          </section>
        )}
      </Show>

      <Show when={site()}>
        {(st) => <SurfReader site={st()} name={props.nameOf(st().peer)} go={(at) => setSite({ ...st(), at })} />}
      </Show>

      <Show when={held().length > 0}>
        <div class="porch-held" data-porch-held>
          <h3>{tr('caCardsYourNodeHolds')}</h3>
          <ul>
            <For each={held()}>
              {(c) => (
                <li data-porch-held-card={c.node_id.toLowerCase()}>
                  <span class="name">{props.nameOf(c.node_id)}</span>
                  <span class="meta">{tr('caCached')}{c.fresh ? '' : tr('caExpired')}</span>
                  <button type="button" class="link" data-porch-held-open onClick={() => setShown({ peer: c.node_id.toLowerCase(), card: c, page: null })}>
                    {tr('caOpen')}</button>
                  <Show when={offers(c.node_id)}>
                    <button type="button" class="link" data-porch-held-refresh disabled={busy() || props.moneyBlocked} onClick={() => void ask(c.node_id, PORCH_CARD_PATH)}>
                      {tr('caRefreshPagePrice')}{' '}{cost(c.node_id)}
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </div>
  );
}

function PorchPageView(props: { page: PorchRead }) {
  const p = () => props.page;
  return (
    <article class="porch-page" data-porch-page={p().path} data-porch-kind={p().kind}>
      <p class="meta">
        {p().path}{' '}{tr('caPaid')}{' '}{fmtAmount(p().amount_msat, 'up')} <TestMoneyMark />
      </p>
      <Switch>
        <Match when={p().status === 'not_found'}>
          <p class="hint" data-porch-not-found>
            {tr('caTheirNodeHasNoPageAt')}{' '}{p().path}{tr('caTheReadWasStillPaid')}</p>
        </Match>
        <Match when={p().status !== 'ok'}>
          <p class="hint" data-porch-unavailable>
            {tr('caTheirNodeCouldNotServe')}{' '}{p().path}{' '}{tr('caRightNowTheReadWasStillPaid')}</p>
        </Match>
        <Match when={p().kind === 'markdown'}>
          <For each={parseMarkdown(p().body)}>{(b) => <BlockView block={b} />}</For>
        </Match>
        <Match when={p().kind === 'text'}>
          <pre class="porch-text">{cleanText(p().body)}</pre>
        </Match>
      </Switch>
    </article>
  );
}

/**
 * A surf site: its title, the pages it holds, and the page open now. Moving
 * between pages (the list, or a link that names a page in the bundle) reads
 * nothing and pays nothing; other links stay text.
 */
function SurfReader(props: { site: Site; name: string; go: (at: string) => void }) {
  const page = () => props.site.bundle.pages.find((p) => p.path === props.site.at) ?? props.site.bundle.pages[0];
  const link = (url: string) => {
    const to = surfTarget(url, props.site.bundle);
    return to ? () => props.go(to) : null;
  };
  return (
    <section class="porch-reader surf-reader" data-surf-reader={props.site.peer}>
      <h3 data-surf-title>{cleanText(props.site.bundle.title) || props.name}</h3>
      <p class="meta" data-surf-paid>{tr('caSurfPaidOnce', fmtAmount(props.site.paid, 'up'))}</p>
      <nav aria-label={tr('caSurfPages')} class="porch-pages" data-surf-pages>
        <For each={props.site.bundle.pages}>
          {(p) => (
            <button
              type="button"
              class="link"
              data-surf-page={p.path}
              aria-current={p.path === page().path ? 'page' : undefined}
              onClick={() => props.go(p.path)}
            >
              {p.path === SURF_INDEX ? tr('caSurfStart') : p.path}
            </button>
          )}
        </For>
      </nav>
      <article class="porch-page" data-surf-open={page().path}>
        <Switch>
          <Match when={page().kind === 'markdown'}>
            <For each={parseMarkdown(page().body)}>{(b) => <BlockView block={b} link={link} />}</For>
          </Match>
          <Match when={page().kind === 'text'}>
            <pre class="porch-text">{cleanText(page().body)}</pre>
          </Match>
        </Switch>
      </article>
    </section>
  );
}

type LinkTo = (url: string) => (() => void) | null;

function BlockView(props: { block: Block; link?: LinkTo }): JSX.Element {
  const b = props.block;
  switch (b.t) {
    case 'h':
      return b.level === 1 ? <h3><Runs runs={b.inline} link={props.link} /></h3> : b.level === 2 ? <h4><Runs runs={b.inline} link={props.link} /></h4> : <h5><Runs runs={b.inline} link={props.link} /></h5>;
    case 'p':
      return <p><Runs runs={b.inline} link={props.link} /></p>;
    case 'quote':
      return <blockquote><Runs runs={b.inline} link={props.link} /></blockquote>;
    case 'code':
      return <pre class="porch-text"><code>{b.text}</code></pre>;
    case 'hr':
      return <hr />;
    case 'list':
      return b.ordered ? (
        <ol><For each={b.items}>{(item) => <li><Runs runs={item} link={props.link} /></li>}</For></ol>
      ) : (
        <ul><For each={b.items}>{(item) => <li><Runs runs={item} link={props.link} /></li>}</For></ul>
      );
  }
}

function Runs(props: { runs: Inline[]; link?: LinkTo }) {
  return (
    <For each={props.runs}>
      {(r) => {
        switch (r.t) {
          case 'code':
            return <code>{r.text}</code>;
          case 'strong':
            return <strong>{r.text}</strong>;
          case 'em':
            return <em>{r.text}</em>;
          case 'link': {
            const open = props.link?.(r.url);
            if (open) {
              return (
                <button type="button" class="link" data-surf-link={r.url} onClick={open}>
                  {r.text}
                </button>
              );
            }
            return (
              <span class="porch-link" data-porch-link>
                {r.text}
                <Show when={r.url && r.url !== r.text}>
                  <span class="meta"> ({r.url})</span>
                </Show>
              </span>
            );
          }
          case 'image':
            return <span class="meta" data-porch-image>{tr('caImage')}{r.text ? `: ${r.text}` : ''}]</span>;
          default:
            return <>{r.text}</>;
        }
      }}
    </For>
  );
}
