// Before real money: what the app says when a computer dies, a device is lost,
// or the box is quit must match what the box can do. Danish first.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HelpPage } from '../src/control/HelpPage';
import { DeviceList } from '../src/control/DeviceList';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref, t } from '../src/i18n';
import { amount } from '../src/control/format';
import { appDa, appEn } from '../src/appCopy';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import type { DeviceKeysView, PairedDevice } from '../src/control/ownerApproval';

const EN = { ...appEn, ...onboardingEn } as Record<string, string>;
const DA = { ...appDa, ...onboardingDa } as Record<string, string>;

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('en'); });
const show = (ui: () => any) => { mount = document.createElement('div'); document.body.appendChild(mount); dispose = render(ui, mount); };

describe('M2: when the computer with the box dies or is replaced', () => {
  it('Help says: never copy the folder, the phrase brings back the wallet, channels need a helper and take days', () => {
    expect(DA.helpNewBoxTitle).toBe('Hvis computeren med din boks dør eller skiftes ud');
    expect(EN.helpNewBoxTitle).toBe('If the computer with your box dies or is replaced');
    expect(DA.helpNewBox).toBe('Kopiér aldrig boksens mappe til en ny computer. Din gendannelsessætning henter din tegnebog tilbage. Penge i åbne betalingskanaler kræver, at en hjælper kører gendannelsen. Det tager dage. Gendan, før du sætter penge ind i den nye boks.');
    expect(EN.helpNewBox).toBe('Never copy your box’s folder to a new computer. Your recovery phrase brings back your wallet. Money in open payment channels needs a helper to run the recovery. That takes days. Restore before you add money to the new box.');
  });

  it('the phrase line at backup and restore says a helper runs the channel recovery', () => {
    expect(DA.obPhraseBringsBack).toBe('Din sætning henter din konto og din tegnebog tilbage. Penge i åbne betalingskanaler kræver, at en hjælper kører gendannelsen. Det tager dage.');
    expect(EN.obPhraseBringsBack).toBe('Your phrase brings back your account and your wallet. Money in open payment channels needs a helper to run the recovery. That takes days.');
  });

  it('no line anywhere suggests copying or moving the data folder', () => {
    for (const [k, v] of Object.entries(EN)) if (/\b(copy|move|migrate)\b[^.]*\bfolder\b/i.test(v)) expect(v, k).toMatch(/\bNever (copy|move|migrate)\b/);
    for (const [k, v] of Object.entries(DA)) if (/\b(kopi\w*|flyt\w*)\b[^.]*\bmappe\w*/i.test(v)) expect(v, k).toMatch(/\baldrig\b/);
  });

  it('each new sentence stays short and the Danish says boks, never node or hub', () => {
    for (const k of ['helpNewBox', 'helpNewBoxTitle', 'obPhraseBringsBack', 'helpLostCap', 'helpQuitTitle', 'helpQuit', 'devListTitle', 'devLost', 'devOwnerCount', 'devOwnerCountOne', 'devAdded', 'devThis', 'devReadError', 'devNone']) {
      for (const s of DA[k].split(/(?<=[.?;])\s+/)) expect(s.split(/\s+/).length, `${k}: ${s}`).toBeLessThanOrEqual(12);
      expect(DA[k], k).not.toMatch(/\b(node|noden|hub|hubben|device|wallet|channel)\b/i);
      expect(EN[k], k).not.toMatch(/\b(node|hub)\b/i);
    }
  });
});

describe('M6: a lost phone names its weekly cap, or says it is unknown', () => {
  it('shows the live weekly figure with "højst"', () => {
    setLanguagePref('da');
    show(() => <HelpPage weeklyMsat={17_500_000} />);
    const lost = mount.querySelector('[data-help-section="lost"]')!;
    expect(lost.querySelector('[data-help-lost-cap]')!.textContent).toBe(t('helpLostCap', amount(17_500_000, 'up')));
    expect(DA.helpLostCap).toBe('Den kan højst bruge {0} om ugen, til du fjerner den.');
    expect(EN.helpLostCap).toBe('It can spend at most {0} a week, until you remove it.');
  });

  it('says nothing about a cap when the figure is not known, never a guess', () => {
    setLanguagePref('da');
    for (const weekly of [null, undefined, 0]) {
      show(() => <HelpPage weeklyMsat={weekly} />);
      const lost = mount.querySelector('[data-help-section="lost"]')!;
      expect(lost.querySelector('[data-help-lost-cap]')).toBeNull();
      expect(lost.textContent).not.toMatch(/ukendt|om ugen/);
      dispose?.(); mount.remove(); dispose = undefined;
    }
    expect('helpLostCapNotKnown' in EN).toBe(false);
    expect('helpLostCapNotKnown' in DA).toBe(false);
  });

  it('the figure is read from the host, on a phone only: the computer would show its own pairing, not the phone', () => {
    const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
    expect(shell).toContain("createResource(() => tab() === 'help' && isMobilePlatform(), () => source.weeklyFigure().catch(() => null))");
    expect(shell).toContain('weeklyMsat={weeklyFigure()}');
    const src = readFileSync(join(__dirname, '../src/control/source.ts'), 'utf8');
    expect(src).toContain("weeklyFigure: () => invoke<number | null>('weekly_budget_figure')");
  });
});

describe('M5: a read-only device list', () => {
  const keys: DeviceKeysView = {
    device_approvals: 'enabled',
    owner_device_count: 2,
    device_keys: [{ key_id: 'k-secret-id-123', fingerprint: 'ab12cd34ef56', name: 'Min telefon', registered_at: 1_765_000_000 }],
  };

  const paired: PairedDevice[] = [
    { name: 'Min Mac', added_at: 1_764_000_000, this_device: false },
    { name: 'Min telefon', added_at: 1_765_000_000, this_device: true },
  ];

  it('lists every paired device from the box; kind and "this device" only on this one', async () => {
    setLanguagePref('da');
    show(() => <DeviceList loadPaired={async () => paired} load={async () => keys} ownFingerprint={() => 'ab12cd34ef56'} kind="phone" />);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-device-row]')).toHaveLength(2));
    const [mac, phone] = [...mount.querySelectorAll('[data-device-row]')];
    expect(mac.textContent).toContain('Min Mac');
    expect(mac.textContent).not.toMatch(/Telefon|Computer|Denne enhed/);
    expect(phone.textContent).toContain('Min telefon');
    expect(phone.textContent).toContain('Telefon');
    expect(phone.textContent).toContain('Denne enhed');
    expect(mount.querySelector('[data-device-only-this]')).toBeNull();
    await vi.waitFor(() => expect(mount.textContent).toContain('Din boks har 2 enheder, der kan godkende.'));
    expect(mount.querySelectorAll('[data-device-list] button')).toHaveLength(0);
  });

  // When GET /pair cannot be read, device-keys lists every owner device on the box, not
  // just this one. "This device" is the one whose fingerprint is this device's own
  // (as approveWhere matches it); without that, no row is labelled.
  const owners: DeviceKeysView = {
    device_approvals: 'enabled',
    owner_device_count: 2,
    device_keys: [
      { key_id: 'k-secret-mac', fingerprint: '99ff88ee77dd', name: 'Min Mac', registered_at: 1_764_000_000 },
      { key_id: 'k-secret-id-123', fingerprint: 'ab12cd34ef56', name: 'Min telefon', registered_at: 1_765_000_000 },
    ],
  };
  const failing = async (): Promise<PairedDevice[]> => { throw new Error('x'); };

  it('falls back to the owner devices and labels only the one with this device\'s fingerprint', async () => {
    setLanguagePref('da');
    show(() => <DeviceList loadPaired={failing} load={async () => owners} ownFingerprint={() => 'AB12CD34EF56'} kind="phone" />);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-device-row]')).toHaveLength(2));
    const [mac, phone] = [...mount.querySelectorAll('[data-device-row]')];
    expect(mac.textContent).toContain('Min Mac');
    expect(mac.textContent).not.toMatch(/Denne enhed|Telefon/);
    expect(phone.textContent).toContain('Min telefon');
    expect(phone.textContent).toContain('Telefon');
    expect(phone.textContent).toContain('Denne enhed');
    expect(phone.textContent).toContain(t('devAdded', new Date(1_765_000_000_000).toLocaleDateString('da-DK', { day: 'numeric', month: 'long', year: 'numeric' })));
    expect(mount.querySelectorAll('[data-device-this]')).toHaveLength(1);
    // The box's own list was not read: it says so, and never claims only this device is shown.
    expect(mount.querySelector('[data-device-read-error]')!.textContent).toBe('Kunne ikke læse dine enheder.');
    expect(mount.querySelector('[data-device-only-this]')).toBeNull();
    const list = mount.querySelector('[data-device-list]')!;
    expect(list.querySelectorAll('button')).toHaveLength(0);
    expect(list.textContent).not.toMatch(/k-secret|ab12cd34ef56|99ff88ee77dd/i);
    expect(list.textContent).toContain('Mistet en enhed? Skriv til den, der hjalp dig i gang.');
    expect(list.textContent).toContain('Din boks har 2 enheder, der kan godkende.');
  });

  it.each([
    ['unknown', () => null],
    ['not among the owner devices', () => '0000aaaa1111'],
  ])('labels no row "this device" when this device\'s fingerprint is %s, and says the list could not be read', async (_why, own) => {
    setLanguagePref('da');
    show(() => <DeviceList loadPaired={failing} load={async () => owners} ownFingerprint={own} kind="phone" />);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-device-row]')).toHaveLength(2));
    expect(mount.querySelector('[data-device-this]')).toBeNull();
    expect(mount.textContent).not.toMatch(/Denne enhed|Telefon/);
    expect(mount.querySelector('[data-device-read-error]')!.textContent).toBe('Kunne ikke læse dine enheder.');
  });

  it('says a failed read, never an empty list', async () => {
    setLanguagePref('da');
    show(() => <DeviceList loadPaired={failing} load={async () => { throw new Error('x'); }} ownFingerprint={() => null} kind="computer" />);
    await vi.waitFor(() => expect(mount.querySelector('[data-device-read-error]')).not.toBeNull());
    expect(mount.querySelector('[data-device-row]')).toBeNull();
  });

  it('Settings → Devices shows the list', async () => {
    show(() => <ControlCenter source={sampleSource({ firstLiveMs: 1e9 })} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />);
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="devices"]')).not.toBeNull());
    mount.querySelector<HTMLButtonElement>('[data-tab="devices"]')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[data-device-list]')).not.toBeNull());
  });
});

describe('M8: quitting stops the box', () => {
  it('Help on the computer that runs the box says it once', () => {
    setLanguagePref('da');
    show(() => <HelpPage localBox />);
    expect(mount.querySelector('[data-help-section="quit"]')!.textContent).toContain("Afslut stopper din boks; så kan du ikke få beskeder. Sluk ikke Mac'en midt i en betaling.");
    expect(EN.helpQuit).toBe('Quit stops your box, so you get no messages. Do not turn off the Mac during a payment.');
  });

  it('not where the box runs elsewhere', () => {
    show(() => <HelpPage />);
    expect(mount.querySelector('[data-help-section="quit"]')).toBeNull();
  });

  it('the quit path is the clean stop the line relies on: TERM, then up to 30 s', () => {
    const rs = readFileSync(join(__dirname, '../src-tauri/src/app.rs'), 'utf8');
    expect(rs).toContain('const NODE_SHUTDOWN_BUDGET: Duration = Duration::from_secs(30);');
    expect(rs).toContain('state.stop_for_quit(NODE_SHUTDOWN_BUDGET);');
    expect(rs).toMatch(/send_signal\(libc::SIGTERM\);\s*match child\.wait_timeout\(budget\)/);
  });
});

it('Settings passes this device\'s fingerprint to the device list', () => {
  const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
  expect(shell).toContain('<DeviceList loadPaired={() => source.pairedDevices()} load={() => source.deviceKeys()} ownFingerprint={() => device()?.fingerprint ?? null}');
  expect('devOnlyThis' in EN).toBe(false);
});

describe('the device list says what it could read, in every case', () => {
  const never = () => new Promise<never>(() => {});
  const fail = async (): Promise<never> => { throw new Error('x'); };
  const row: PairedDevice = { name: 'Min telefon', added_at: 1_765_000_000, this_device: true };
  const ownerKeys = (n: number): DeviceKeysView => ({
    device_approvals: 'enabled',
    owner_device_count: n,
    device_keys: Array.from({ length: n }, (_, i) => ({ key_id: `k${i}`, fingerprint: `f${i}`, name: `Enhed ${i}`, registered_at: 1_765_000_000 })),
  });
  type Case = [string, () => Promise<PairedDevice[]>, () => Promise<DeviceKeysView>, { rows: number; none: boolean; error: boolean }];
  const cases: Case[] = [
    ['box list still loading', never, async () => ownerKeys(1), { rows: 0, none: false, error: false }],
    ['box list read, with rows', async () => [row], async () => ownerKeys(1), { rows: 1, none: false, error: false }],
    ['box list read, no rows', async () => [], async () => ownerKeys(0), { rows: 0, none: true, error: false }],
    ['box list failed, fallback still loading', fail, never, { rows: 0, none: false, error: false }],
    ['box list failed, fallback with rows', fail, async () => ownerKeys(2), { rows: 2, none: false, error: true }],
    ['box list failed, fallback with no rows', fail, async () => ownerKeys(0), { rows: 0, none: false, error: true }],
    ['box list failed, fallback failed too', fail, fail, { rows: 0, none: false, error: true }],
  ];

  it.each(cases)('%s', async (_name, loadPaired, load, want) => {
    setLanguagePref('da');
    show(() => <DeviceList loadPaired={loadPaired} load={load} ownFingerprint={() => null} kind="phone" />);
    // Let every settled promise land before reading.
    await new Promise((r) => setTimeout(r, 20));
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-device-row]')).toHaveLength(want.rows));
    expect(mount.textContent!.includes('Ingen enheder at vise.'), 'no-devices line').toBe(want.none);
    expect(mount.querySelectorAll('[data-device-read-error]')).toHaveLength(want.error ? 1 : 0);
    // Never both "no devices" and "could not read".
    expect(want.none && want.error).toBe(false);
  });
});

// #958 counts a device as able to approve only while the box has device approvals on
// (device_approvals === 'enabled', with owner_device_count). The list's "can approve"
// line follows the same rule, so the two never disagree.
describe('who can approve agrees with first-contact self approval', () => {
  const keysWith = (device_approvals: string, n: number): DeviceKeysView => ({
    device_approvals, owner_device_count: n,
    device_keys: Array.from({ length: n }, (_, i) => ({ key_id: `k${i}`, fingerprint: `f${i}`, name: `Enhed ${i}`, registered_at: 1_765_000_000 })),
  });
  it.each([
    ['enabled', 1, 'Din boks har 1 enhed, der kan godkende.'],
    ['enabled', 2, 'Din boks har 2 enheder, der kan godkende.'],
    ['seed_not_encrypted', 1, null],
    ['unavailable', 2, null],
    ['enabled', 0, null],
  ] as const)('approvals %s with %i owner devices', async (state, n, line) => {
    setLanguagePref('da');
    show(() => <DeviceList loadPaired={async () => []} load={async () => keysWith(state, n)} ownFingerprint={() => null} kind="computer" />);
    await vi.waitFor(() => expect(mount.textContent).toContain('Ingen enheder at vise.'));
    await new Promise((r) => setTimeout(r, 10));
    const count = mount.querySelector('[data-device-owner-count]');
    expect(count?.textContent ?? null).toBe(line);
  });
});
