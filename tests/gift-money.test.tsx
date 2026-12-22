// A friend's gift can run on every Bitcoin network. It is "test money" only when this box says
// it is on a test network; on real money, or when that is not known, it is "starter money".
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { giftLine, giftMoney } from '../src/control/giftMoney';
import { ControlCenter } from '../src/control/Shell';
import { controlDa, controlEn } from '../src/controlCopy';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setLanguagePref('en'); });

const NETWORKS: [string | null | undefined, boolean][] = [
  ['signet', true], ['regtest', true], ['testnet', true], ['testnet4', true],
  ['bitcoin', false], ['mainnet', false], ['future-network', false], ['', false], [null, false], [undefined, false],
];

it.each(NETWORKS)('network %s: test money %s', (network, test) => {
  expect([giftMoney(network), giftLine(network, 'caStarterBitcoinRequest')]).toEqual(test ? ['test money', 'Test money request'] : ['starter money', 'Starter money request']);
  setLanguagePref('da');
  expect([giftMoney(network), giftLine(network, 'caStarterBitcoinRequest')]).toEqual(test ? ['testpenge', 'Anmodning om testpenge'] : ['startpenge', 'Anmodning om startpenge']);
});

describe('the gift in + New', () => {
  async function page(network: string | undefined, readFrom = SAMPLE_OWN_ID) {
    setLanguagePref('da');
    const source = sampleSource({ firstLiveMs: 1e9 });
    const overview = source.nodeOverview;
    source.nodeOverview = async () => ({ ...await overview(), node_id: readFrom, network } as never);
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-track="new"]')).not.toBeNull());
    mount.querySelector<HTMLElement>('[data-track="new"]')!.click();
    await vi.waitFor(() => expect(mount!.querySelector('[data-starter-include]')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    return mount.querySelector('.new-grid')!.parentElement!.textContent!;
  }
  it.each(['signet', 'regtest', 'testnet'])('%s: testpenge', async (network) => {
    const text = await page(network);
    expect(text).toMatch(/Medtag testpenge/);
    expect(text).toMatch(/Anmodning om testpenge/);
    expect(text).not.toMatch(/startpenge/i);
  });
  it.each(['bitcoin', 'mainnet', 'future-network', undefined])('%s: startpenge, never testpenge', async (network) => {
    const text = await page(network);
    expect(text).toMatch(/Medtag startpenge/);
    expect(text).toMatch(/Anmodning om startpenge/);
    expect(text).not.toMatch(/testpenge/i);
  });
  it('a network read from another box says nothing about this one', async () => {
    expect(await page('signet', 'e'.repeat(64))).not.toMatch(/testpenge/i);
  });
});

it('no text fixes the gift’s name: each asks for the word', () => {
  for (const copy of [controlEn, controlDa]) {
    for (const key of ['caIncludeStarterBitcoin', 'caIncludeStarterBitcoinApproveFirst', 'caStarterBitcoinUpTo', 'caStarterBitcoinRequest', 'caStarterBitcoin',
      'caStarterBitcoinAvailableAfterTheyApprove', 'caRequestStarterBitcoin', 'caYourStarterBitcoinRequestAsAQRCode', 'caWaitingForStarterBitcoin'] as const) {
      expect(copy[key], key).toContain('{0}');
    }
    expect(Object.values(copy).filter((v) => /starter.?bitcoin|start-?bitcoin/i.test(v))).toEqual([]);
  }
});
