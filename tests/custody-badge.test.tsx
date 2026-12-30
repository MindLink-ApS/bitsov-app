import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import * as platformModule from '../src/platform';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { custodyBadge, CustodyBadgeView } from '../src/control/custody';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { CustodyMode } from '../src/control/types';

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); vi.restoreAllMocks(); });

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
      expect(badge).toMatchObject({ label: 'Keys are on the box, not this device', tone: 'warn', note: 'Whoever can reach the box can spend its bitcoin.' });
      expect(badge.label).not.toMatch(/your|own|host|phone/i);
      // The warning is the desktop one, unchanged: never weaker.
      expect(badge.title).toBe(custodyBadge('hosted_custody', 'desktop')!.title);
      expect(badge.title).toContain('Whoever can reach that computer or server can spend its bitcoin and read its messages.');
    }
    // The desktop keeps the warning badge, and no other mode changes on a phone.
    expect(custodyBadge('hosted_custody', 'desktop')).toMatchObject({ label: 'Hosted custody', tone: 'warn' });
    expect(custodyBadge('hosted_custody', 'desktop')!.note).toBeUndefined();
    for (const mode of ['local_seed', 'encrypted_seed', 'money_signer', 'remote_signer'] as const) {
      expect(custodyBadge(mode, 'ios')).toEqual(custodyBadge(mode, 'desktop'));
    }
  });

  it('keeps explicit hosted reports distinct without weakening derived or legacy warnings', () => {
    for (const platform of ['ios', 'android'] as const) {
      for (const reported of ['hosted_custody', 'local_seed', 'encrypted_seed', undefined, null, 'unknown'] as const) {
        const badge = custodyBadge('hosted_custody', platform, reported as CustodyMode | null | undefined)!;
        expect(badge.label).toBe(reported === 'hosted_custody' ? 'Hosted custody' : 'Keys are on the box, not this device');
        expect(badge.tone).toBe('warn');
        expect(badge.note).toBe('Whoever can reach the box can spend its bitcoin.');
        expect(badge.title).toBe(custodyBadge('hosted_custody', 'desktop')!.title);
        expect(custodyBadge('hosted_custody', 'desktop', reported as CustodyMode)).toEqual(custodyBadge('hosted_custody', 'desktop'));
      }
      for (const mode of ['local_seed', 'encrypted_seed', 'remote_signer', 'money_signer'] as const) {
        expect(custodyBadge(mode, platform, 'hosted_custody')).toEqual(custodyBadge(mode, platform));
      }
    }
  });

  it.each(['hosted_custody', 'encrypted_seed'] as const)('both phone surfaces use the original %s report', async (reported) => {
    vi.spyOn(platformModule, 'appPlatform').mockReturnValue('ios');
    const source = sampleSource({ firstLiveMs: 1e9 });
    const base = await source.nodeOverview();
    source.nodeOverview = async () => ({ ...base, custody_mode: 'hosted_custody', reported_custody_mode: reported, read_at: Date.now() });
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mountIn());
    for (const tab of ['node', 'wallet']) {
      await vi.waitFor(() => expect(mount.querySelector(`[data-tab="${tab}"]`)).not.toBeNull());
      (mount.querySelector(`[data-tab="${tab}"]`) as HTMLButtonElement).click();
      if (tab === 'wallet') {
        await vi.waitFor(() => expect(mount.querySelector('[data-open-wallet-page]')).not.toBeNull());
        (mount.querySelector('[data-open-wallet-page]') as HTMLButtonElement).click();
      }
      const surface = () => mount.querySelector(tab === 'wallet' ? '[data-wallet-page]' : '[data-panel="node"]');
      await vi.waitFor(() => expect(surface()?.querySelector('[data-custody-more] summary')?.textContent).toBe(
        reported === 'hosted_custody' ? 'Hosted custody' : 'Keys are on the box, not this device'));
      const summary = surface()!.querySelector('[data-custody-more] summary')!;
      expect(summary.classList.contains('warn')).toBe(true);
      expect(surface()?.querySelector('[data-custody-note]')?.textContent).toBe('Whoever can reach the box can spend its bitcoin.');
      expect(surface()?.querySelector('[data-custody-detail]')?.textContent).toContain('read its messages');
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
    expect(more.querySelector('summary')?.classList.contains('warn')).toBe(true);
    expect(note.classList.contains('custody-note')).toBe(true);
    expect(more.querySelector('[data-custody-detail]')?.textContent).toBe(custodyBadge('hosted_custody', 'desktop')!.title);
    dispose(); mount.remove();
    dispose = render(() => <CustodyBadgeView mode="hosted_custody" platform="desktop" />, mountIn());
    expect(mount.querySelector('details')).toBeNull();
    expect(mount.querySelector('[data-custody-note]')).toBeNull();
    expect(mount.querySelector('span[data-custody="hosted_custody"]')?.getAttribute('title')).toContain('Whoever can reach');
  });

  it('opens the whole warning when the summary is tapped', () => {
    dispose = render(() => <CustodyBadgeView mode="hosted_custody" platform="ios" />, mountIn());
    const more = mount.querySelector<HTMLDetailsElement>('details[data-custody-more]')!;
    const detail = more.querySelector('[data-custody-detail]')!;
    expect(more.open).toBe(false);
    more.querySelector('summary')!.click();
    expect(more.open).toBe(true);
    expect(detail.closest('details')).toBe(more);
    expect(detail.textContent).toContain('Whoever can reach that computer or server can spend its bitcoin and read its messages.');
  });

  it('says the same in Danish, on screen: the line in view and the whole warning on a tap', async () => {
    const { setLanguagePref } = await import('../src/i18n');
    setLanguagePref('da');
    try {
      const badge = custodyBadge('hosted_custody', 'ios')!;
      expect(badge.label).toBe('Nøglerne ligger på boksen, ikke på denne enhed');
      expect(badge.note).toBe('Den, der har adgang til boksen, kan bruge dens bitcoin.');
      expect(badge.tone).toBe('warn');
      expect(badge.title).toContain('Den, der har adgang til den computer eller server, kan bruge dens bitcoin og læse dens beskeder.');
      dispose = render(() => <CustodyBadgeView mode="hosted_custody" platform="ios" />, mountIn());
      expect(mount.querySelector('summary[data-custody="hosted_custody"]')?.textContent).toBe(badge.label);
      expect(mount.querySelector('[data-custody-note]')?.textContent).toBe(badge.note);
      mount.querySelector('summary')!.click();
      expect(mount.querySelector<HTMLDetailsElement>('details[data-custody-more]')!.open).toBe(true);
      expect(mount.querySelector('[data-custody-detail]')?.textContent).toBe(badge.title);
    } finally { setLanguagePref('en'); }
  });

  it('places wrapping phone custody lines in the iOS wallet hero', () => {
    const root = document.documentElement;
    const previous = root.dataset.platform;
    root.dataset.platform = 'ios';
    try {
      const hero = document.createElement('section');
      hero.className = 'wallet-hero';
      mount = document.createElement('div');
      mount.appendChild(hero);
      document.body.appendChild(mount);
      dispose = render(() => <CustodyBadgeView mode="hosted_custody" platform="ios" />, hero);
      const more = hero.querySelector('.custody-more');
      const note = hero.querySelector('.custody-note');
      expect(more?.parentElement).toBe(hero);
      expect(note?.parentElement).toBe(hero);
      expect(more?.querySelector('summary.contact-pill.warn')).not.toBeNull();
      expect(note?.classList.contains('hint')).toBe(true);
      expect(root.dataset.platform).toBe('ios');
      const css = readFileSync(join(__dirname, '../src/styles.css'), 'utf8');
      expect(css).toMatch(/\.wallet-hero > \.custody-more,\s*\n\.wallet-hero > \.custody-note \{[^}]*align-self:\s*stretch[^}]*min-width:\s*0/);
      expect(css).toMatch(/\.custody-more > summary \{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere[^}]*height:\s*auto/);
      expect(css).toMatch(/\.custody-note \{[^}]*color:\s*var\(--warn\)[^}]*overflow-wrap:\s*anywhere/);
    } finally {
      if (previous === undefined) delete root.dataset.platform;
      else root.dataset.platform = previous;
    }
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

  it.each([
    ['en', 'Remove the connection to your box', 'BitSov on this Mac forgets the way to your box. Your money and contacts stay on the box. To connect again you need a new pairing link from it.', 'Yes, remove it', 'The saved link is removed. Your money is still on your box. This window stays connected until you quit BitSov (Cmd-Q): quit now.'],
    ['da', 'Fjern forbindelsen til din boks', 'BitSov på denne Mac glemmer vejen til din boks. Dine penge og kontakter bliver på boksen. For at forbinde igen skal du bruge et nyt parringslink fra den.', 'Ja, fjern den', 'Det gemte link er fjernet. Dine penge er stadig på din boks. Dette vindue er forbundet, indtil du afslutter BitSov (Cmd-Q): afslut nu.'],
  ] as const)('an app that only connects to a box elsewhere never offers this Mac; removing the connection asks first (%s)', async (lang, open, asks, yes, done) => {
    setLanguagePref(lang);
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.remoteAccessForget = vi.fn(async () => {});
    dispose = render(() => <ControlCenter source={source} active ready remote remoteOnly error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mountIn());
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="node"]')).not.toBeNull());
    (mount.querySelector('[data-tab="node"]') as HTMLButtonElement).click();
    const el = (sel: string) => mount.querySelector<HTMLButtonElement>(`[data-panel="node"] ${sel}`);
    await vi.waitFor(() => expect(el('[data-remove-connection]')?.textContent).toBe(open));
    expect(el('[data-use-local]')).toBeNull();
    el('[data-remove-connection]')!.click();
    expect(el('[data-remove-connection-asks]')!.textContent).toContain(asks);
    expect(source.remoteAccessForget).not.toHaveBeenCalled();
    el('[data-remove-connection-keep]')!.click();
    expect(el('[data-remove-connection-asks]')).toBeNull();
    el('[data-remove-connection]')!.click();
    expect(el('[data-remove-connection-yes]')!.textContent).toBe(yes);
    el('[data-remove-connection-yes]')!.click();
    await vi.waitFor(() => expect(mount.textContent).toContain(done));
    expect(source.remoteAccessForget).toHaveBeenCalledTimes(1);
    // The host is told that the person was asked: without that word it forgets nothing in such an app.
    expect(source.remoteAccessForget).toHaveBeenCalledWith(true, SAMPLE_OWN_ID);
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
