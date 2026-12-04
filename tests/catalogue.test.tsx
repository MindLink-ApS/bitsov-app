import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import config, { catalogueFlag as buildFlag } from '../vite.config';
import { CataloguePanel } from '../src/control/Catalogue';
import { catalogueFlag, licenceWords, priceWords, sellerWords, sourceText } from '../src/control/catalogueText';
import { sampleCatalogue } from '../src/control/sample';
import type { CatalogueEntry, CatalogueRead } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
import { setDenom } from '../src/control/prefs';

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
let dispose: (() => void) | undefined;
let host: HTMLDivElement;

function mount(read: () => Promise<CatalogueRead>, nodeHasCatalogue = true, network: string | null = 'signet') {
  const catalogue = vi.fn(read);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <CataloguePanel source={{ catalogue }} nodeHasCatalogue={nodeHasCatalogue} network={network} />, host);
  return catalogue;
}

beforeEach(() => { setLanguagePref('en'); setDenom('sats'); });
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; setLanguagePref('en'); });

describe('build flag', () => {
  it.each([undefined, '', '0', 'true', 'yes', '1'])('shows the catalogue only for VITE_CATALOGUE=1 (%s)', (value) => {
    expect(catalogueFlag({ VITE_CATALOGUE: value })).toBe(value === '1');
    expect(buildFlag({ VITE_CATALOGUE: value })).toBe(value === '1' ? '1' : '0');
  });
  it('takes the flag from the shared build process, off unless set', () => {
    expect(config.define?.['import.meta.env.VITE_CATALOGUE']).toBe(JSON.stringify(buildFlag(process.env)));
    expect(catalogueFlag()).toBe(process.env.VITE_CATALOGUE === '1');
  });
});

describe('plain words', () => {
  it.each([
    [{ unit: 'message', msat: 2_000 }, '2 sats per message', '2 sats pr. besked'],
    [{ unit: 'minute', msat: 60_000 }, '60 sats per minute', '60 sats pr. minut'],
    [{ unit: 'call', msat: 1_000 }, '1 sat per call', '1 sat pr. opkald'],
    [{ unit: 'free', msat: 0 }, 'No extra charge. Your normal price per message still applies.', 'Ingen ekstra betaling. Din normale pris pr. besked gælder stadig.'],
  ] as const)('price %j', (price, en, da) => {
    expect(priceWords(price)).toBe(en);
    setLanguagePref('da');
    expect(priceWords(price)).toBe(da);
  });
  it('rounds a partial sat up and says it is rounded', () => {
    expect(priceWords({ unit: 'message', msat: 1_500 })).toBe('about 2 sats per message');
  });
  it('says an unknown unit is not stated', () => {
    expect(priceWords({ unit: 'year', msat: 1 } as unknown as CatalogueEntry['price'])).toBe('Price not stated');
  });
  it('names the licence and a choice of licences, in English and Danish', () => {
    expect(licenceWords('MIT')).toBe('Open source · MIT licence');
    expect(licenceWords('MIT OR Apache-2.0')).toBe('Open source · MIT or Apache-2.0 licence');
    setLanguagePref('da');
    expect(licenceWords('MIT')).toBe('Open source · MIT-licens');
    expect(licenceWords('MIT OR Apache-2.0')).toBe('Open source · MIT eller Apache-2.0-licens');
  });
  it('shows the source address as text without its scheme or hidden characters', () => {
    expect(sourceText('https://example.org/voice‮notes')).toBe('example.org/voicenotes');
  });
  it('says who offers it', () => {
    expect(sellerWords({ own: true, outside: false })).toBe('You');
    expect(sellerWords({ own: false, outside: true })).toBe('Another person');
    expect(sellerWords({ own: false, outside: false })).toBe('Run by the same people as your box');
    setLanguagePref('da');
    expect(sellerWords({ own: false, outside: true })).toBe('En anden person');
  });
});

describe('catalogue screen', () => {
  it.each([
    ['signet', true], ['regtest', true], ['testnet', true],
    ['mainnet', false], [null, false], ['future-network', false],
  ] as const)('says "test network only" only on a test network (%s)', async (network, test) => {
    mount(async () => sampleCatalogue(), true, network);
    await flush();
    expect(host.querySelector('[data-catalogue-test-network]') !== null).toBe(test);
    expect(host.querySelector('[data-catalogue-no-pay]') !== null).toBe(!test);
    expect(host.textContent).not.toMatch(test ? /Nothing on this screen pays/ : /No real money/);
  });
  it('lists entries with licence and price in plain words, and offers no buy button', async () => {
    mount(async () => sampleCatalogue());
    await flush();
    const entries = host.querySelectorAll('[data-catalogue-entry]');
    expect(entries).toHaveLength(2);
    expect(host.textContent).toContain('Voice notes');
    expect(host.textContent).toContain('2 sats per message');
    expect(host.textContent).toContain('Open source · MIT or Apache-2.0 licence');
    expect(host.textContent).toContain('example.org/voice-notes');
    expect(host.textContent).toContain('Another person');
    expect(host.textContent).toContain('You cannot buy from the catalogue yet.');
    expect(host.querySelectorAll('button')).toHaveLength(0);
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent?.toLowerCase()).not.toMatch(/\bbuy now\b|\bpay\b/);
  });

  it('reads in Danish', async () => {
    setLanguagePref('da');
    mount(async () => sampleCatalogue());
    await flush();
    expect(host.textContent).toContain('Katalog');
    expect(host.textContent).toContain('2 sats pr. besked');
    expect(host.textContent).toContain('Open source · MIT eller Apache-2.0-licens');
    expect(host.textContent).toContain('Du kan ikke købe fra kataloget endnu.');
  });

  it('shows text from another node as text, never as markup', async () => {
    const read = sampleCatalogue();
    read.entries[1].name = '<a href="https://evil.example">Click</a>';
    read.entries[1].summary = '<img src=x onerror=alert(1)>';
    mount(async () => read);
    await flush();
    expect(host.querySelector('a')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('<a href="https://evil.example">Click</a>');
  });

  it('does not ask a node without the catalogue', async () => {
    const catalogue = mount(async () => sampleCatalogue(), false);
    await flush();
    expect(catalogue).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Your box does not keep a catalogue yet.');
  });

  it('says when there is nothing yet', async () => {
    mount(async () => ({ enabled: true, publishing: false, outside_sellers: 0, entries: [] }));
    await flush();
    expect(host.querySelector('[data-catalogue-empty]')).not.toBeNull();
  });

  it('offers a retry when the read fails, and reads once more', async () => {
    let fail = true;
    const catalogue = mount(async () => { if (fail) throw new Error('down'); return sampleCatalogue(); });
    await flush();
    expect(host.querySelector('[data-catalogue-failed]')).not.toBeNull();
    fail = false;
    host.querySelector<HTMLButtonElement>('[data-catalogue-retry]')!.click();
    await flush();
    expect(catalogue).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll('[data-catalogue-entry]')).toHaveLength(2);
  });
});
