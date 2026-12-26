/**
 * The deposit panel, state by state: each state shows exactly the status lines that are true in it,
 * and no line from another state (waiting while refused, "send here" at the ceiling, and so on).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { Fund } from '../src/App';
import { BETA_CAP_REACHED, fundingGate, markWordsSaved, assumeWordsSavedForTests } from '../src/control/fundingGate';
import type { Source } from '../src/control/source';
import type { WalletOverview } from '../src/control/types';

const NODE = 'cd'.repeat(32);
const ADDRESS = 'bc1qdepositaddressxxxxxxxxxxxxxxxxxxxxxx';
const wallet = (sats: number): WalletOverview => ({ balance_msat: sats * 1000, lightning_outbound_msat: 0, onchain_total_sats: sats, channels: [] });
const under = () => fundingGate(NODE, wallet(1_000), true, 50_000, 0);
const atCap = () => fundingGate(NODE, wallet(50_000), true, 50_000, 0);
const deposit = (over: Record<string, unknown> = {}) => ({ current_step: 'awaiting_funding', tier: 'full', funding_address: ADDRESS,
  funding_amount_sats_required: 10_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false, ...over });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

// Every status line the panel can show, by what it says (English).
const LINES: Record<string, (root: HTMLElement) => boolean> = {
  form: (r) => !!r.querySelector('[data-fund-start]') && r.querySelector('[data-fund-start]')!.textContent === 'Get a deposit address',
  starting: (r) => r.querySelector('[data-fund-start]')?.textContent === 'Starting…',
  waitingAddress: (r) => r.textContent!.includes('Waiting for the box to produce a deposit address'),
  sendHere: (r) => r.textContent!.includes('Send on-chain bitcoin to this address'),
  waitingDeposit: (r) => r.textContent!.includes('Waiting for your deposit.'),
  funded: (r) => !!r.querySelector('.funded'),
  refused: (r) => !!r.querySelector('[data-fund-refused]'),
  addressFailed: (r) => !!r.querySelector('[data-deposit-error]'),
  startFailed: (r) => r.textContent!.includes('Could not get a deposit address.'),
  stateFailed: (r) => r.textContent!.includes('Could not read the deposit status'),
  capReached: (r) => !!r.querySelector('[data-fund-cap-reached]'),
};
const shown = (root: HTMLElement) => Object.keys(LINES).filter((k) => LINES[k](root) && k !== 'sendHere').sort();

let root: HTMLElement;
let dispose: (() => void) | undefined;
beforeEach(() => { setLanguagePref('en'); assumeWordsSavedForTests(false); markWordsSaved(NODE); root = document.createElement('div'); document.body.append(root); });
afterEach(() => { dispose?.(); dispose = undefined; root.remove(); vi.useRealTimers(); });

type Setup = { fundState: () => Promise<unknown>; fundingAddress?: () => Promise<unknown>; fundStart?: () => Promise<unknown>; gate?: () => ReturnType<typeof under> };
const mount = (s: Setup) => {
  const [gate, setGate] = createSignal(s.gate ?? under);
  const source = { fundState: vi.fn(s.fundState), fundingAddress: vi.fn(s.fundingAddress ?? (async () => ({ address: ADDRESS, network: null, note: null }))),
    fundStart: vi.fn(s.fundStart ?? (async () => deposit())) } as unknown as Source;
  dispose = render(() => <Fund source={source} ready={() => true} gate={() => gate()()} />, root);
  return { source, setGate };
};
const submit = () => root.querySelector<HTMLFormElement>('form.panel')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
const refusal = { code: BETA_CAP_REACHED, message: 'Your box has reached the ceiling. Add nothing more.' };

describe('deposit panel: one true line per state', () => {
  it('idle: the start form only', async () => {
    mount({ fundState: async () => null });
    await flush();
    expect(shown(root)).toEqual(['form']);
  });

  it('asking: the button says it is starting, nothing else', async () => {
    mount({ fundState: async () => null, fundStart: () => new Promise(() => {}) });
    await flush();
    submit();
    await flush();
    expect(shown(root)).toEqual(['starting']);
  });

  it('waiting: started, no address yet', async () => {
    mount({ fundState: async () => deposit({ funding_address: null }), fundingAddress: () => new Promise(() => {}) });
    await flush();
    expect(shown(root)).toEqual(['waitingAddress']);
  });

  it('address shown: the address, and waiting for the deposit', async () => {
    mount({ fundState: async () => deposit() });
    await flush();
    expect(root.querySelector('code.address')?.textContent).toBe(ADDRESS);
    expect(shown(root)).toEqual(['waitingDeposit']);
  });

  it('seen: part of the deposit arrived; the same line, with the amount seen', async () => {
    mount({ fundState: async () => deposit({ funding_amount_sats_received: 4_000 }) });
    await flush();
    expect(root.querySelector('.progress .numbers')?.textContent).toMatch(/4\u202f000 sats of 10\u202f000/);
    expect(shown(root)).toEqual(['waitingDeposit']);
  });

  it('funded: funding seen only', async () => {
    mount({ fundState: async () => deposit({ funded: true, funding_amount_sats_received: 10_000 }) });
    await flush();
    expect(shown(root)).toEqual(['funded']);
  });

  it('refused (address request): the refusal, never still waiting', async () => {
    mount({ fundState: async () => deposit({ funding_address: null }), fundingAddress: async () => { throw refusal; } });
    await flush();
    expect(shown(root)).toEqual(['refused']);
    expect(root.querySelector('[data-fund-refused]')!.textContent).toBe(refusal.message);
  });

  it('refused (start): the refusal under the form, never a failure or [object Object]', async () => {
    mount({ fundState: async () => null, fundStart: async () => { throw refusal; } });
    await flush();
    submit();
    await flush();
    expect(shown(root)).toEqual(['form', 'refused']);
    expect(root.textContent).not.toContain('[object Object]');
  });

  it('failed (address request): the failure, never still waiting', async () => {
    mount({ fundState: async () => deposit({ funding_address: null }), fundingAddress: async () => { throw 'HTTP 400: no address'; } });
    await flush();
    expect(shown(root)).toEqual(['addressFailed']);
  });

  it('failed (start): the failure under the form', async () => {
    mount({ fundState: async () => null, fundStart: async () => { throw 'HTTP 500'; } });
    await flush();
    submit();
    await flush();
    expect(shown(root)).toEqual(['form', 'startFailed']);
  });

  it('node offline before any answer: the read failure only', async () => {
    mount({ fundState: async () => { throw 'offline'; } });
    await flush();
    expect(shown(root)).toEqual(['stateFailed']);
  });

  it('node offline during a deposit: the address stays, the read failure replaces the waiting lines', async () => {
    vi.useFakeTimers();
    let n = 0;
    mount({ fundState: async () => { if (n++ === 0) return deposit(); throw 'offline'; } });
    await flush();
    expect(shown(root)).toEqual(['waitingDeposit']);
    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    expect(root.querySelector('code.address')?.textContent).toBe(ADDRESS);
    expect(shown(root)).toEqual(['stateFailed']);
  });

  it('cap reached mid-way with an address: progress stays, the address gives way to "send nothing more", the ceiling line replaces "waiting for your deposit"', async () => {
    const { setGate } = mount({ fundState: async () => deposit({ funding_amount_sats_received: 4_000 }) });
    await flush();
    setGate(() => atCap);
    await flush();
    // An address takes any amount: at the ceiling it is not shown.
    expect(root.querySelector('code.address')).toBeNull();
    expect(root.querySelector('svg.qr')).toBeNull();
    expect(root.querySelector('[data-fund-send-nothing]')?.textContent).toBe('Send nothing more to this address.');
    expect(root.querySelector('.progress')).not.toBeNull();
    expect(LINES.sendHere(root)).toBe(false);
    expect(shown(root)).toEqual(['capReached']);
  });

  it('cap reached mid-way without an address: the ceiling line, never waiting or the old refusal twice', async () => {
    const { setGate } = mount({ fundState: async () => deposit({ funding_address: null }), fundingAddress: async () => { throw refusal; } });
    await flush();
    expect(shown(root)).toEqual(['refused']);
    setGate(() => atCap);
    await flush();
    expect(shown(root)).toEqual(['capReached']);
  });

  it('cap reached after a failed start: the ceiling line, no form and no stale "try again"', async () => {
    const { setGate } = mount({ fundState: async () => null, fundStart: async () => { throw 'HTTP 500'; } });
    await flush();
    submit();
    await flush();
    setGate(() => atCap);
    await flush();
    expect(shown(root)).toEqual(['capReached']);
  });
});
