import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { menuSpendNow, rememberUsable, resetUsableChannelsForTests, spendNow } from '../src/control/wallet';
import { sendPrecheck } from '../src/control/sendPrecheck';
import type { Channel, WalletOverview } from '../src/control/types';

// The box counts only channels it can use this moment. In the morning, or while the other side restarts, the
// one channel is there with its money and not connected: that is not "0 sats".

const channel = (over: Partial<Channel> = {}): Channel => ({ channel_id: 'c1', peer_pubkey: `02${'c1'.repeat(32)}`, capacity_msat: 100_000_000, local_balance_msat: 9_000_000, remote_balance_msat: 90_000_000, active: true, ...over });
const wallet = (channels: Channel[], spendable: number | null | undefined): WalletOverview => ({
  balance_msat: 9_000_000, lightning_outbound_msat: channels.filter((c) => c.active).reduce((s, c) => s + c.local_balance_msat, 0),
  onchain_spendable_sats: 0, onchain_total_sats: 0, onchain_pending_sats: 0, anchor_reserve_sats: 0, closing_sats: 0, contested_sats: 0,
  ...(spendable === undefined ? {} : { lightning_spendable_sats: spendable }), channels,
});
const up = () => wallet([channel()], 9_000), away = () => wallet([channel({ active: false })], 0);
const BOX = 'b0'.repeat(32), OTHER = 'c7'.repeat(32);
const EN = 'Your money is there. Your box is getting its connection, so you can’t send yet.';
const DA = 'Dine penge er der. Din boks er ved at få forbindelse, så du kan ikke sende endnu.';

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount!.querySelector<T>(s);
const text = (s: string) => $(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
beforeEach(() => { localStorage.clear(); resetUsableChannelsForTests(); });
afterEach(() => { dispose?.(); mount?.remove(); dispose = undefined; mount = undefined; vi.restoreAllMocks(); vi.useRealTimers(); setLanguagePref('en'); localStorage.clear(); resetUsableChannelsForTests(); });

describe('one rule for what can be spent', () => {
  it.each<[string, WalletOverview[], WalletOverview, number | 'connecting' | null]>([
    ['the channel was usable before and is away now', [up()], away(), 'connecting'],
    ['usable, and nothing left: a true 0', [up()], wallet([channel({ local_balance_msat: 0 })], 0), 0],
    ['one usable and empty beside one that is away: what is usable counts', [up()], wallet([channel({ active: false }), channel({ channel_id: 'c2', local_balance_msat: 0 })], 0), 0],
    ['opening for the first time', [], wallet([channel({ active: false })], 0), 0],
    ['another one opening while the known one is gone', [up()], wallet([channel({ channel_id: 'c9', active: false })], 0), 0],
    ['closing: the channel is off the list and the box says what is closing', [up()], { ...wallet([], 0), closing_sats: 9_000 }, 0],
    ['away, and nothing of ours in it', [up()], wallet([channel({ active: false, local_balance_msat: 0 })], 0), 0],
    ['the box does not say', [up()], wallet([channel({ active: false })], undefined), null],
    ['back again', [up(), away()], up(), 9_000],
  ])('%s', (_name, before, now, want) => {
    before.forEach((w) => rememberUsable(w, BOX));
    rememberUsable(now, BOX);
    expect(spendNow(now, false, BOX)).toBe(want);
    // A box that is not ready says nothing at all.
    expect(spendNow(now, true, BOX)).toBeNull();
    expect(menuSpendNow(now, false, true, BOX)).toBeNull();
  });

  it('is remembered over a restart of the app', () => {
    rememberUsable(up(), BOX);
    resetUsableChannelsForTests({ keepStored: true });
    expect(spendNow(away(), false, BOX)).toBe('connecting');
    // The same box, however its id is written.
    expect(spendNow(away(), false, ` ${BOX.toUpperCase()} `)).toBe('connecting');
  });

  it('two boxes with the same channel id: what one could use says nothing about the other', () => {
    rememberUsable(up(), BOX);
    rememberUsable(away(), OTHER);
    expect(spendNow(away(), false, OTHER)).toBe(0);
    expect(spendNow(away(), false, BOX)).toBe('connecting');
    // Neither pushes the other out.
    rememberUsable(up(), OTHER);
    resetUsableChannelsForTests({ keepStored: true });
    expect([BOX, OTHER].map((b) => spendNow(away(), false, b))).toEqual(['connecting', 'connecting']);
  });

  it('a channel that closed is forgotten: a new one with its id is opening for the first time', () => {
    rememberUsable(up(), BOX);
    rememberUsable(wallet([channel({ channel_id: 'c2' })], 9_000), BOX);
    resetUsableChannelsForTests({ keepStored: true });
    expect(spendNow(away(), false, BOX)).toBe(0);
    expect(localStorage.getItem('bitsov.channels.usable.v1')).not.toContain('c1');
    // Also when nothing is left.
    rememberUsable(up(), BOX);
    rememberUsable(wallet([], 0), BOX);
    expect(spendNow(away(), false, BOX)).toBe(0);
  });

  it('a box set up again is another box; the same one restored starts with the channels it lists', () => {
    rememberUsable(up(), BOX);
    expect(spendNow(away(), false, OTHER)).toBe(0);
    rememberUsable(wallet([], 0), BOX);
    rememberUsable(away(), BOX);
    expect(spendNow(away(), false, BOX)).toBe(0);
  });

  it('while the box is not known nothing is remembered, and nothing is said about the money', () => {
    for (const nobody of ['', '  ', null, undefined]) {
      rememberUsable(up(), nobody);
      expect(localStorage.getItem('bitsov.channels.usable.v1')).toBeNull();
      expect(spendNow(away(), false, nobody)).toBeNull();
      // A figure that needs no memory stands.
      expect(spendNow(up(), false, nobody)).toBe(9_000);
      expect(spendNow(wallet([], 0), false, nobody)).toBe(0);
    }
  });

  it.each(['["c1"]', 'null', '7', '"c1"', '{broken', `{"${'b0'.repeat(32)}":"c1"}`, `{"${'b0'.repeat(32)}":{"c1":true}}`, `{"${'b0'.repeat(32)}":[7,null,["c1"]]}`])('a stored shape that is old or wrong is empty: %s', (stored) => {
    localStorage.setItem('bitsov.channels.usable.v1', stored);
    resetUsableChannelsForTests({ keepStored: true });
    expect(spendNow(away(), false, BOX)).toBe(0);
    rememberUsable(up(), BOX);
    expect(spendNow(away(), false, BOX)).toBe('connecting');
  });

  it('stays small: many boxes and many channels, the newest kept', () => {
    for (let b = 0; b < 40; b++) rememberUsable(up(), b.toString(16).padStart(64, '0'));
    const many = Array.from({ length: 400 }, (_, i) => channel({ channel_id: `x${i}` }));
    rememberUsable(wallet(many, 9_000), BOX);
    const kept = JSON.parse(localStorage.getItem('bitsov.channels.usable.v1')!) as Record<string, string[]>;
    expect(Object.keys(kept).length).toBeLessThanOrEqual(10);
    expect(kept[BOX].length).toBeLessThanOrEqual(100);
    expect(spendNow(away(), false, (39).toString(16).padStart(64, '0'))).toBe('connecting');
    expect(spendNow(away(), false, (0).toString(16).padStart(64, '0'))).toBe(0);
  });

  it('works for this session when storage is off', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('off'); });
    rememberUsable(up(), BOX);
    expect(spendNow(away(), false, BOX)).toBe('connecting');
  });

  it.each([['en', EN], ['da', DA]] as const)('the check before a payment names the connection, never too little (%s)', (lang, line) => {
    setLanguagePref(lang);
    const input = { ready: true, cooldown: false, allInMsat: 5_000_000, budget: null, target: 'app:invoice-payments', nowMs: 0, invoiceOk: true };
    expect(sendPrecheck({ ...input, spendableSats: 'connecting' })).toEqual({ code: 'connecting', line });
    expect(sendPrecheck({ ...input, spendableSats: 0 })?.code).toBe('spendable');
    // A box that is not ready keeps its own words.
    expect(sendPrecheck({ ...input, ready: false, spendableSats: 'connecting' })?.code).toBe('not_ready');
  });
});

describe('on the pages', () => {
  let now: WalletOverview;
  async function open(lang: 'en' | 'da' = 'en') {
    setLanguagePref(lang);
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.wallet = async () => now;
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
    return source;
  }
  const avatar = () => $('[data-profile]')!.click();
  const openWallet = async () => {
    avatar();
    await vi.waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
    $('[data-open-wallet]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-balance]')).not.toBeNull());
  };
  const refresh = () => $<HTMLButtonElement>('[data-wallet-refresh]')!.click();
  const tab = async (id: string) => { $<HTMLButtonElement>(`[data-wallet-tab="${id}"]`)!.click(); await vi.waitFor(() => expect($(`[data-wallet-page="${id}"]`)).not.toBeNull()); };

  it.each([['en', EN], ['da', DA]] as const)('the headline and the channel totals: no 0 while it connects, and back without a reload (%s)', async (lang, line) => {
    now = up();
    await open(lang);
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')?.getAttribute('data-wallet-spend-now')).toBe('9000'));
    now = away(); refresh();
    await vi.waitFor(() => expect(text('[data-wallet-spend-connecting]')).toBe(line));
    expect($('[data-wallet-spend-now]')).toBeNull();
    expect($('[data-wallet-spend-unknown]')).toBeNull();
    await tab('channels');
    await vi.waitFor(() => expect(text('[data-channels-connecting]')).toBe(line));
    expect(text('[data-channels-summary]')).not.toMatch(/\b0 sats/);
    now = up(); refresh();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')?.getAttribute('data-wallet-spend-now')).toBe('9000'));
    expect($('[data-wallet-spend-connecting]')).toBeNull();
    expect($('[data-channels-connecting]')).toBeNull();
    expect(text('[data-channels-summary]').replace(/[\s.,]/g, '')).toContain('9000sats');
  });

  it('a true 0 is still 0, on the page and in the menu', async () => {
    now = wallet([channel({ local_balance_msat: 0 })], 0);
    await open();
    avatar();
    await vi.waitFor(() => expect(text('[data-avatar-balance]')).toMatch(/^0 sats/));
    expect($('[data-avatar-connecting]')).toBeNull();
    $('[data-open-wallet]')!.click();
    await vi.waitFor(() => expect(text('[data-wallet-spend-now]')).toBe('You can spend 0 sats now from your channels.'));
  });

  it('a read asked of one box is never kept for the next one', async () => {
    let answer: (w: WalletOverview) => void = () => {};
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.wallet = () => new Promise((done) => { answer = done; });
    const [box, setBox] = createSignal(BOX);
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={box()} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
    const old = answer;
    setBox(OTHER);
    old(up());
    await new Promise((done) => setTimeout(done, 50));
    expect(localStorage.getItem('bitsov.channels.usable.v1') ?? '').not.toContain('c1');
  });

  it('the same box with its id written another way is the same box: its read is kept', async () => {
    let answer: (w: WalletOverview) => void = () => {};
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.wallet = () => new Promise((done) => { answer = done; });
    const [box, setBox] = createSignal(BOX);
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={box()} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
    const asked = answer;
    setBox(` ${BOX.toUpperCase()} `);
    asked(up());
    await vi.waitFor(() => expect(spendNow(away(), false, BOX)).toBe('connecting'));
  });

  it.each([['en', 'Connecting'], ['da', 'Får forbindelse']] as const)('the menu says it is connecting, with no figure (%s)', async (lang, word) => {
    rememberUsable(up(), SAMPLE_OWN_ID);
    now = away();
    await open(lang);
    avatar();
    await vi.waitFor(() => expect(text('[data-avatar-connecting]')).toBe(word));
    expect($('[data-avatar-balance]')).toBeNull();
  });
});
