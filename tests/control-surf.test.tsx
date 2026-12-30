import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { PorchPanel } from '../src/control/Porch';
import { meshSurfOn, parseSurf, surfTarget, SURF_PATH } from '../src/control/surf';
import type { Source } from '../src/control/source';
import type { ActionError, PaymentQuote, Peer, PorchRead, SpendView } from '../src/control/types';

const ROBIN = 'a'.repeat(64);
const QUOTE: PaymentQuote = { principal_msat: 1000, max_routing_fee_msat: 5000, total_msat: 6000 };
const OPEN: SpendView = { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 } as SpendView;
const PEERS: Peer[] = [
  { node_id: ROBIN, addr: '34.90.12.8:9735', label: 'Robin', connected: true, fingerprint: 'aaaaaaaa', porch: true },
];

const BUNDLE = JSON.stringify({
  v: 0,
  title: 'Robin',
  pages: [
    { path: '/index.md', content_type: 'text/markdown', body: '# Home\n\nSee [about](about.txt), [notes](/notes.md#top) or [web](https://x.invalid/about.txt).' },
    { path: '/about.txt', content_type: 'text/plain', body: 'Plain about.' },
    { path: '/notes.md', content_type: 'text/markdown', body: '# Notes\n\nBack [home](./index.md).' },
  ],
});

function surfRead(body = BUNDLE): PorchRead {
  return { node_id: ROBIN, path: SURF_PATH, status: 'ok', kind: 'surf', body, card: null, amount_msat: 1000, total_msat: 6000, message_id: 'm1' };
}

type Stub = { source: Source; quotes: [string, string][]; reads: [string, string, number][] };

function stub(read: () => PorchRead | ActionError): Stub {
  const quotes: [string, string][] = [];
  const reads: [string, string, number][] = [];
  const source = {
    porchQuote: async (peer: string, path: string) => {
      quotes.push([peer, path]);
      return QUOTE;
    },
    porchRead: async (peer: string, path: string, maxMsat: number) => {
      reads.push([peer, path, maxMsat]);
      const r = read();
      if ('code' in r) throw r;
      return r;
    },
    porchCards: async () => [],
  } as unknown as Source;
  return { source, quotes, reads };
}

let root: HTMLDivElement;
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  root?.remove();
});

function mount(s: Stub, surf: boolean | undefined = true) {
  root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(
    () => (
      <PorchPanel
        source={s.source}
        now={Date.now()}
        peers={PEERS}
        nodeReads
        moneyBlocked={false}
        spend={OPEN}
        spendGate={<span data-spend-gate />}
        nameOf={() => 'Robin'}
        surf={surf}
      />
    ),
    root,
  );
}

const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel);
const click = (sel: string) => $<HTMLButtonElement>(sel)!.click();
const tick = () => new Promise((r) => setTimeout(r, 0));

async function visit() {
  click(`[data-surf-visit="${ROBIN}"]`);
  await tick();
  click('[data-porch-confirm]');
  await tick();
}

describe('mesh surf bundle', () => {
  it('is off unless the build sets VITE_MESH_SURF=1', () => {
    expect(meshSurfOn({})).toBe(false);
    expect(meshSurfOn({ VITE_MESH_SURF: '0' })).toBe(false);
    expect(meshSurfOn({ VITE_MESH_SURF: '1' })).toBe(true);
  });

  it('reads only text pages, index first, each once, within the limits', () => {
    expect(parseSurf(BUNDLE)?.pages.map((p) => [p.path, p.kind])).toEqual([
      ['/index.md', 'markdown'], ['/about.txt', 'text'], ['/notes.md', 'markdown'],
    ]);
    const index = { path: '/index.md', content_type: 'text/markdown', body: 'x' };
    for (const pages of [
      [],
      [{ path: '/about.md', content_type: 'text/markdown', body: 'x' }],
      [{ ...index, content_type: 'text/html' }],
      [index, { path: '/app.js', content_type: 'text/plain', body: 'x' }],
      [index, { path: '/a/b.md', content_type: 'text/markdown', body: 'x' }],
      [index, index],
      [index, ...Array.from({ length: 32 }, (_, i) => ({ path: `/p${i}.md`, content_type: 'text/markdown', body: 'x' }))],
    ]) {
      expect(parseSurf(JSON.stringify({ v: 0, title: '', pages })), JSON.stringify(pages).slice(0, 60)).toBeNull();
    }
    expect(parseSurf(JSON.stringify({ v: 1, title: '', pages: [index] }))).toBeNull();
    expect(parseSurf('not json')).toBeNull();
  });

  it('follows links to pages in the bundle only', () => {
    const bundle = parseSurf(BUNDLE)!;
    expect(surfTarget('about.txt', bundle)).toBe('/about.txt');
    expect(surfTarget('/notes.md#top', bundle)).toBe('/notes.md');
    expect(surfTarget('./index.md', bundle)).toBe('/index.md');
    for (const outside of ['https://x.invalid/about.txt', '//x.invalid/a.md', 'javascript:alert(1)', '/missing.md', '../index.md', '']) {
      expect(surfTarget(outside, bundle), outside).toBeNull();
    }
  });
});

describe('mesh surf reader', () => {
  it('shows no visit button with the flag off', async () => {
    mount(stub(() => surfRead()), false);
    await tick();
    expect($('[data-surf-visit]')).toBeNull();
    expect($('[data-porch-open-card]')).not.toBeNull();
  });

  it('pays one read after review, then moves between pages for free', async () => {
    const s = stub(() => surfRead());
    mount(s);
    await tick();
    click(`[data-surf-visit="${ROBIN}"]`);
    await tick();
    expect(s.quotes[s.quotes.length - 1]).toEqual([ROBIN, SURF_PATH]);
    expect($('[data-porch-review-what]')!.textContent).toBe('Visit pages from Robin');
    expect($('[data-surf-one-payment]')).not.toBeNull();
    expect(s.reads).toEqual([]);
    click('[data-porch-confirm]');
    await tick();
    expect(s.reads).toEqual([[ROBIN, SURF_PATH, 6000]]);
    expect($('[data-surf-title]')!.textContent).toBe('Robin');
    expect($('[data-surf-open]')!.getAttribute('data-surf-open')).toBe('/index.md');
    expect($('[data-surf-pages]')!.querySelectorAll('button').length).toBe(3);

    // An outside link stays text; links to bundle pages open them locally.
    expect($('[data-surf-link="https://x.invalid/about.txt"]')).toBeNull();
    click('[data-surf-link="about.txt"]');
    await tick();
    expect($('[data-surf-open]')!.getAttribute('data-surf-open')).toBe('/about.txt');
    expect($('[data-surf-open] pre')!.textContent).toBe('Plain about.');
    click('[data-surf-page="/notes.md"]');
    await tick();
    click('[data-surf-link="./index.md"]');
    await tick();
    expect($('[data-surf-open]')!.getAttribute('data-surf-open')).toBe('/index.md');
    expect(s.reads.length).toBe(1);
    expect(s.quotes.filter(([, p]) => p === SURF_PATH).length).toBe(1);
  });

  it('never renders page text as markup', async () => {
    const body = JSON.stringify({ v: 0, title: '<b>x</b>', pages: [{ path: '/index.md', content_type: 'text/markdown', body: '<img src=x onerror=alert(1)><script>alert(1)</script>' }] });
    mount(stub(() => surfRead(body)));
    await tick();
    await visit();
    expect($('[data-surf-reader] img')).toBeNull();
    expect($('[data-surf-reader] script')).toBeNull();
    expect($('[data-surf-title]')!.textContent).toBe('<b>x</b>');
  });

  it('shows a contacts-only refusal as the plain sentence, nothing read', async () => {
    const message = 'Their node shows its pages to its own contacts only, and it has not added you. Ask them to add you as a contact. Nothing was paid.';
    const s = stub(() => ({ code: 'surf_contacts_only', message }));
    mount(s);
    await tick();
    await visit();
    expect($('[data-soft-error="porch-error"] [data-soft-summary]')!.textContent).toBe(message);
    expect($('[data-surf-reader]')).toBeNull();
  });

  it('says what was paid when a bundle cannot be shown', async () => {
    mount(stub(() => surfRead('{"v":0}')));
    await tick();
    await visit();
    expect($('[data-surf-reader]')).toBeNull();
    expect($('[data-soft-error="porch-error"]')!.textContent).toContain('Paid 1 sat');
  });
});
