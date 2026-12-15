import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { custodyBadge, CustodyBadgeView } from '../src/control/custody';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { CustodyMode } from '../src/control/types';

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); });

function mountIn() {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  return mount;
}

describe('custody badge (node REMOTE-SIGNER.md §2)', () => {
  it('words each mode, with hosted custody as the warning that says who can spend', () => {
    expect(custodyBadge('local_seed')).toMatchObject({ label: 'Recovery phrase on this computer, not encrypted', tone: 'plain' });
    expect(custodyBadge('encrypted_seed')).toMatchObject({ label: 'Encrypted recovery phrase', tone: 'ok' });
    const hosted = custodyBadge('hosted_custody')!;
    expect(hosted).toMatchObject({ label: 'Hosted custody', tone: 'warn' });
    expect(hosted.title).toContain('The recovery phrase is on another computer or server, or this connection is not proven local.');
    expect(hosted.title).toContain('Whoever can reach that computer or server can spend its bitcoin and read its messages.');
    expect(hosted.title).not.toContain('Use this Mac instead');
    const money = custodyBadge('money_signer')!;
    expect(money).toMatchObject({ label: 'Money on your device', tone: 'warn' });
    expect(money.title).toContain('NodeId chat-identity private key stays on the server');
    const remote = custodyBadge('remote_signer')!;
    expect(remote).toMatchObject({ label: 'Your keys, remote node', tone: 'ok' });
    expect(remote.title).toContain('identity root stay on your device');
    expect(remote.title).toContain('Transport and storage keys');
  });

  it('on a phone or tablet, says where the keys are instead of “hosted”, with who can spend still in view', () => {
    for (const platform of ['ios', 'android'] as const) {
      const badge = custodyBadge('hosted_custody', platform)!;
      expect(badge).toMatchObject({ label: 'Keys are on the box, not this device', tone: 'plain', note: 'Whoever can reach the box can spend its bitcoin.' });
      expect(badge.label).not.toMatch(/your|own|host|phone/i);
      // The warning is the desktop one, unchanged: never weaker.
      expect(badge.title).toBe(custodyBadge('hosted_custody', 'desktop')!.title);
      expect(badge.title).toContain('Whoever can reach that computer or server can spend its bitcoin and read its messages.');
    }
    // The desktop keeps the warning badge, and no other mode changes on a phone.
    expect(custodyBadge('hosted_custody', 'desktop')).toMatchObject({ label: 'Hosted custody', tone: 'warn' });
    expect(custodyBadge('hosted_custody', 'desktop')!.note).toBeUndefined();
    for (const mode of ['encrypted_seed', 'money_signer', 'remote_signer'] as const) {
      expect(custodyBadge(mode, 'ios')).toEqual(custodyBadge(mode, 'desktop'));
    }
  });

  it('on a phone the badge opens the whole warning on a tap; the desktop keeps its hover text', () => {
    dispose = render(() => <CustodyBadgeView mode="hosted_custody" platform="ios" />, mountIn());
    const more = mount.querySelector('details[data-custody-more]')!;
    expect(more.querySelector('summary[data-custody="hosted_custody"]')?.textContent).toBe('Keys are on the box, not this device');
    // Who can spend is on screen without a tap: it sits outside the closed details.
    const note = mount.querySelector('[data-custody-note]')!;
    expect(note.textContent).toBe('Whoever can reach the box can spend its bitcoin.');
    expect(note.closest('details')).toBeNull();
    expect((more as HTMLDetailsElement).open).toBe(false);
    expect(more.querySelector('[data-custody-detail]')?.textContent).toBe(custodyBadge('hosted_custody', 'desktop')!.title);
    dispose(); mount.remove();
    dispose = render(() => <CustodyBadgeView mode="hosted_custody" platform="desktop" />, mountIn());
    expect(mount.querySelector('details')).toBeNull();
    expect(mount.querySelector('[data-custody-note]')).toBeNull();
    expect(mount.querySelector('span[data-custody="hosted_custody"]')?.getAttribute('title')).toContain('Whoever can reach');
  });

  it('says the same in Danish: the line in view and the whole warning on a tap', async () => {
    const { setLanguagePref } = await import('../src/i18n');
    setLanguagePref('da');
    try {
      const badge = custodyBadge('hosted_custody', 'ios')!;
      expect(badge.label).toBe('Nøglerne ligger på boksen, ikke på denne enhed');
      expect(badge.note).toBe('Den, der kan nå boksen, kan bruge dens bitcoin.');
      expect(badge.title).toContain('Den, der har adgang til den computer eller server, kan bruge dens bitcoin og læse dens beskeder.');
    } finally { setLanguagePref('en'); }
  });

  it('claims nothing for an older node or an unknown value', () => {
    expect(custodyBadge(undefined)).toBeNull();
    expect(custodyBadge(null)).toBeNull();
    expect(custodyBadge('trust_me' as CustodyMode)).toBeNull();
    dispose = render(() => <CustodyBadgeView mode={undefined} />, mountIn());
    expect(mount.querySelector('[data-custody]')).toBeNull();
  });

  it.each([
    ['hosted_custody', 'Hosted custody'],
    ['encrypted_seed', 'Encrypted recovery phrase'],
  ] as const)('the Node panel shows %s', async (mode, label) => {
    const source = sampleSource({ firstLiveMs: 1e9 });
    const base = await source.nodeOverview();
    source.nodeOverview = async () => ({ ...base, custody_mode: mode, read_at: Date.now() });
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mountIn());
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="node"]')).not.toBeNull());
    (mount.querySelector('[data-tab="node"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mount.querySelector('[data-panel="node"] [data-custody]')).not.toBeNull());
    const badge = mount.querySelector('[data-panel="node"] [data-custody]')!;
    expect(badge.textContent).toBe(label);
    expect(badge.getAttribute('data-custody')).toBe(mode);
  });

  it.each([true, false, undefined])('the Node panel offers Use this Mac instead only for remote connections (remote=%s)', async (remote) => {
    const source = sampleSource({ firstLiveMs: 1e9 });
    const base = await source.nodeOverview();
    source.nodeOverview = async () => ({ ...base, custody_mode: 'hosted_custody', read_at: Date.now() });
    dispose = render(() => <ControlCenter source={source} active ready remote={remote} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mountIn());
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="node"]')).not.toBeNull());
    (mount.querySelector('[data-tab="node"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mount.querySelector('[data-panel="node"] [data-custody]')).not.toBeNull());
    const control = mount.querySelector('[data-panel="node"] [data-use-local]');
    if (remote) {
      expect(control).not.toBeNull();
      expect(control!.textContent).toBe('Use this Mac instead');
    } else {
      expect(control).toBeNull();
    }
  });

  it('the Node panel has no Keys row when the node does not say', async () => {
    const source = sampleSource({ firstLiveMs: 1e9 });
    const base = await source.nodeOverview();
    source.nodeOverview = async () => ({ ...base, custody_mode: undefined, read_at: Date.now() });
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mountIn());
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="node"]')).not.toBeNull());
    (mount.querySelector('[data-tab="node"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mount.querySelector('[data-panel="node"] dl')).not.toBeNull());
    expect(mount.querySelector('[data-panel="node"]')!.textContent).not.toContain('Keys');
  });
});
