import { t as tr } from '../i18n';
// Catalogue v0: open-source software that settled contacts run on their own
// nodes, signed by the node that offers it. Read only. There is no buy button
// yet: a price here is what the seller states, and nothing on this screen pays.
import { createSignal, For, onMount, Show } from 'solid-js';
import type { CatalogueRead } from './types';
import type { Source } from './source';
import { shortId } from './format';
import { licenceWords, oneLine, priceWords, sellerWords, sourceText } from './catalogueText';

type Props = {
  source: Pick<Source, 'catalogue'>;
  /** The node advertises `catalogue_v0`. */
  nodeHasCatalogue: boolean;
  /** Node-reported network from the overview; absent when unknown. */
  network?: string | null;
  nameOf?: (id: string) => string;
};

export function CataloguePanel(props: Props) {
  const [read, setRead] = createSignal<CatalogueRead | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [loading, setLoading] = createSignal(false);

  const load = async () => {
    if (!props.nodeHasCatalogue || loading()) return;
    setLoading(true);
    setFailed(false);
    try {
      setRead(await props.source.catalogue());
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  onMount(() => void load());

  const testNetwork = () => ['signet', 'testnet', 'testnet4', 'regtest'].includes(props.network ?? '');
  const seller = (id: string) => oneLine(props.nameOf?.(id) ?? shortId(id));

  return (
    <div class="panel catalogue" data-panel="catalogue">
      <h2>{tr('catTitle')}</h2>
      <p class="hint">{tr('catIntro')}</p>
      <Show when={testNetwork()} fallback={<p class="hint" data-catalogue-no-pay>{tr('catNothingPays')}</p>}>
        <p class="hint" data-catalogue-test-network>{tr('catTestNetwork')}</p>
      </Show>
      <Show when={props.nodeHasCatalogue} fallback={<p class="hint" data-catalogue-off>{tr('catOff')}</p>}>
        <Show when={failed()}>
          <p class="hint" role="alert" data-catalogue-failed>
            {tr('catLoadFailed')}{' '}
            <button type="button" class="link" data-catalogue-retry onClick={() => void load()}>{tr('catTryAgain')}</button>
          </p>
        </Show>
        <Show when={read()}>
          {(r) => (
            <Show when={r().entries.length > 0} fallback={<p class="hint" data-catalogue-empty>{tr('catEmpty')}</p>}>
              <ul class="catalogue-list" data-catalogue-list>
                <For each={r().entries}>
                  {(entry) => (
                    <li class="catalogue-entry" data-catalogue-entry={`${entry.seller}:${entry.id}`} data-outside={entry.outside}>
                      <h3>{oneLine(entry.name)}</h3>
                      <Show when={oneLine(entry.summary)}>{(summary) => <p>{summary()}</p>}</Show>
                      <dl>
                        <dt>{tr('catPriceLabel')}</dt>
                        <dd data-catalogue-price>{priceWords(entry.price)}</dd>
                        <dt>{tr('catLicenceLabel')}</dt>
                        <dd data-catalogue-licence>{licenceWords(entry.licence)}</dd>
                        <dt>{tr('catRunsAsLabel')}</dt>
                        <dd>{oneLine(entry.service)}</dd>
                        <dt>{tr('catSourceLabel')}</dt>
                        <dd data-catalogue-source>{sourceText(entry.source_url)}</dd>
                        <dt>{tr('catOfferedByLabel')}</dt>
                        <dd data-catalogue-seller>
                          {sellerWords(entry)}
                          <Show when={!entry.own}>{` · ${seller(entry.seller)}`}</Show>
                        </dd>
                      </dl>
                    </li>
                  )}
                </For>
              </ul>
              <p class="hint" data-catalogue-no-buy>{tr('catNoBuyYet')}</p>
            </Show>
          )}
        </Show>
      </Show>
    </div>
  );
}
