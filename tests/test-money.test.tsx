/**
 * Test money is marked from the box's own answer only: signet, testnet and regtest say "Test money",
 * mainnet never does, and an unknown network or a reading from another box says neither.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { moneyKindOf, resetTestMoneyForTests, setMoneyNetwork, TestMoneyFirst, TestMoneyMark } from '../src/control/testMoney';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
let host: HTMLElement;
let dispose: (() => void) | undefined;
beforeEach(() => { resetTestMoneyForTests(); setLanguagePref('en'); host = document.createElement('div'); document.body.append(host); });
afterEach(() => { dispose?.(); dispose = undefined; host.remove(); resetTestMoneyForTests(); setLanguagePref('en'); });

const mark = () => host.querySelector('[data-test-money]')?.textContent ?? null;
const first = () => host.querySelector('[data-test-money-first]')?.textContent ?? null;

describe('which money a network is', () => {
  it.each([
    ['signet', 'test'], ['testnet', 'test'], ['regtest', 'test'], ['Signet', 'test'],
    ['mainnet', 'real'], ['bitcoin', 'real'],
    [null, null], [undefined, null], ['', null], ['sample', null], ['liquid', null],
  ] as const)('%s → %s', (network, kind) => {
    expect(moneyKindOf(network)).toBe(kind);
  });
});

describe('the mark', () => {
  it.each(['signet', 'testnet', 'regtest'])('%s: "Test money" / "Testpenge"', (network) => {
    setMoneyNetwork(A, network);
    dispose = render(() => <TestMoneyMark />, host);
    expect(mark()).toBe('Test money');
    setLanguagePref('da');
    expect(mark()).toBe('Testpenge');
  });

  it.each([['mainnet'], ['bitcoin'], [null], ['sample']])('%s: no mark, never test', (network) => {
    setMoneyNetwork(A, network);
    dispose = render(() => <TestMoneyMark />, host);
    expect(mark()).toBeNull();
    expect(host.textContent).not.toMatch(/test/i);
  });

  it('nothing read yet: no mark', () => {
    dispose = render(() => <TestMoneyMark />, host);
    expect(mark()).toBeNull();
  });

  it('a change of box: the old box\'s answer is dropped until the new box answers for itself', () => {
    setMoneyNetwork(A, 'signet');
    dispose = render(() => <TestMoneyMark />, host);
    expect(mark()).toBe('Test money');
    setMoneyNetwork(B, null);
    expect(mark()).toBeNull();
    setMoneyNetwork(B, 'mainnet');
    expect(mark()).toBeNull();
    setMoneyNetwork(A, 'signet');
    expect(mark()).toBe('Test money');
    setMoneyNetwork(null, 'signet');
    expect(mark()).toBeNull();
  });
});

describe('the first time in the wallet', () => {
  it('one sentence, once per box, in Danish and English', () => {
    setLanguagePref('da');
    setMoneyNetwork(A, 'signet');
    dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBe('Det her er testpenge. De er ikke noget værd og kan ikke hæves.');
    setLanguagePref('en');
    expect(first()).toBe('This is test money. It is worth nothing and cannot be cashed out.');
    dispose(); dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBeNull();
    // Another test box, chosen while the wallet is open: its own first time, then seen.
    setMoneyNetwork(B, 'regtest');
    expect(first()).not.toBeNull();
    dispose(); dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBeNull();
  });

  it('never on mainnet or an unknown network, and not used up there', () => {
    setMoneyNetwork(A, 'mainnet');
    dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBeNull();
    setMoneyNetwork(A, null);
    dispose(); dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBeNull();
    setMoneyNetwork(A, 'signet');
    expect(first()).not.toBeNull();
  });

  it('the network arrives after the wallet opened: the sentence shows then, and only then counts as seen', () => {
    dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBeNull();
    setMoneyNetwork(A, null);
    expect(first()).toBeNull();
    expect(localStorage.getItem(`bitsov.test-money-seen.${A}`)).toBeNull();
    setMoneyNetwork(A, 'signet');
    expect(first()).toBe('This is test money. It is worth nothing and cannot be cashed out.');
    dispose(); dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBeNull();
  });

  it('another test box chosen while the wallet stays open: its own first time shows', () => {
    setMoneyNetwork(A, 'mainnet');
    dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).toBeNull();
    setMoneyNetwork(B, 'regtest');
    expect(first()).not.toBeNull();
    // Back to a test box already seen in this visit and then left: not again.
    setMoneyNetwork(A, 'signet');
    expect(first()).not.toBeNull();
    setMoneyNetwork(B, 'regtest');
    expect(first()).toBeNull();
  });

  it('test box, then another box, then back: the sentence is not shown again for the box already seen', () => {
    setMoneyNetwork(A, 'signet');
    dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).not.toBeNull();
    for (const other of [[B, 'mainnet'], [B, null], [A, 'mainnet'], [null, null]] as const) {
      setMoneyNetwork(other[0], other[1]);
      expect(first()).toBeNull();
      setMoneyNetwork(A, 'signet');
      expect(first()).toBeNull();
    }
  });

  it('goes away at once if the box turns out not to be a test box', () => {
    setMoneyNetwork(A, 'signet');
    dispose = render(() => <TestMoneyFirst />, host);
    expect(first()).not.toBeNull();
    setMoneyNetwork(B, null);
    expect(first()).toBeNull();
  });
});
