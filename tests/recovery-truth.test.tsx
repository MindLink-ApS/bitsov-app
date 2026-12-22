// Before real money: what the app says when a computer dies, a device is lost,
// or the box is quit must match what the box can do. Danish first.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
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
    expect(DA.helpNewBox).toBe('Kopiér aldrig boksens mappe til en ny computer. Gendan den aldrig fra en backup, heller ikke på samme Mac. Din gendannelsessætning henter din tegnebog tilbage. Penge i åbne betalingskanaler kræver, at en hjælper kører gendannelsen. Det tager dage. Gendan, før du sætter penge ind i den nye boks.');
    expect(EN.helpNewBox).toBe('Never copy your box’s folder to a new computer. Never restore it from a backup, not even on the same Mac. Your recovery phrase brings back your wallet. Money in open payment channels needs a helper to run the recovery. That takes days. Restore before you add money to the new box.');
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
    for (const k of ['helpNewBox', 'helpNewBoxTitle', 'obPhraseBringsBack', 'helpLostCap', 'helpBackupKept', 'helpBackupNotKept', 'helpQuitTitle', 'helpQuit', 'devListTitle', 'devLost', 'devOwnerCount', 'devOwnerCountOne', 'devAdded', 'devThis', 'devReadError', 'devNone']) {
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
    expect(lost.querySelector('[data-help-lost-cap]')!.textContent).toBe(t('helpLostCap', amount(17_500_000, 'down')));
    expect(DA.helpLostCap).toBe('Denne enhed kan højst bruge {0} om ugen. Hver enhed har sin egen grænse.');
    expect(EN.helpLostCap).toBe('This device can spend at most {0} a week. Each device has its own limit.');
  });

  // The figure is this pairing's own weekly cap: two devices with different limits each say
  // their own, as this device's, and neither says it is the lost device's.
  it('two devices with different limits each name their own cap, as this device', () => {
    setLanguagePref('da');
    const said: string[] = [];
    for (const weekly of [17_500_000, 2_000_000]) {
      show(() => <HelpPage weeklyMsat={weekly} />);
      const line = mount.querySelector('[data-help-section="lost"] [data-help-lost-cap]')!.textContent!;
      expect(line).toBe(t('helpLostCap', amount(weekly, 'down')));
      expect(line.startsWith('Denne enhed')).toBe(true);
      said.push(line);
      (dispose as (() => void) | undefined)?.(); mount.remove(); dispose = undefined;
    }
    expect(said[0]).not.toBe(said[1]);
    expect(said[0]).toContain(amount(17_500_000, 'down'));
    expect(said[1]).toContain(amount(2_000_000, 'down'));
    expect(EN.helpLostCap).not.toMatch(/^It\b|the lost|that (phone|device)/i);
  });

  // A limit rounds down, as the grant does: a part sat never shows as more than may be spent.
  it('the cap rounds down, as the grant does', () => {
    setLanguagePref('en');
    show(() => <HelpPage weeklyMsat={17_500_999} />);
    const line = mount.querySelector('[data-help-lost-cap]')!.textContent!;
    expect(line).toBe(t('helpLostCap', amount(17_500_999, 'down')));
    expect(line).toContain(amount(17_500_000, 'down'));
    expect(readFileSync(join(__dirname, '../src/control/HelpPage.tsx'), 'utf8')).not.toMatch(/helpLostCap', amount\([^)]*'up'\)/);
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

// An enrolment on the same page, or Settings opened again, reads the rows and the count again.
describe('the device list reads again', () => {
  it('a new reread value loads the rows and the count afresh', async () => {
    setLanguagePref('da');
    let n = 1;
    const rowsOf = (k: number): PairedDevice[] => Array.from({ length: k }, (_, i) => ({ name: `Enhed ${i}`, added_at: 1_765_000_000, this_device: i === 0 }));
    const keysOf = (k: number): DeviceKeysView => ({
      device_approvals: 'enabled', owner_device_count: k,
      device_keys: Array.from({ length: k }, (_, i) => ({ key_id: `k${i}`, fingerprint: `f${i}`, name: `Enhed ${i}`, registered_at: 1_765_000_000 })),
    });
    const loadPaired = vi.fn(async () => rowsOf(n));
    const load = vi.fn(async () => keysOf(n));
    const [seq, setSeq] = createSignal(0);
    show(() => <DeviceList loadPaired={loadPaired} load={load} ownFingerprint={() => null} kind="computer" reread={seq} />);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-device-row]')).toHaveLength(1));
    await vi.waitFor(() => expect(mount.querySelector('[data-device-owner-count]')?.textContent).toBe('Din boks har 1 enhed, der kan godkende.'));
    n = 2;
    setSeq(1);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-device-row]')).toHaveLength(2));
    await vi.waitFor(() => expect(mount.querySelector('[data-device-owner-count]')?.textContent).toBe('Din boks har 2 enheder, der kan godkende.'));
    expect(loadPaired).toHaveBeenCalledTimes(2);
  });

  it('Settings rereads on opening again on Devices and after an enrolment or an added device', () => {
    const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
    expect(shell).toContain("createEffect(on(contextOpen, (open, was) => { if (open && was === false && untrack(tab) === 'devices') rereadDevices(); }));");
    expect(shell).toContain('createEffect(on(() => `${device()?.state ?? \'\'}|${device()?.fingerprint ?? \'\'}|${device()?.owner_device_count ?? \'\'}`, rereadDevices, { defer: true }));');
    expect(shell).toContain('<AddDevice api={input => afterDeviceChange(source.addDevice(input))}');
    expect(shell).toContain('joinDevice={input => afterDeviceChange(source.joinDevice(input))}');
    expect(shell).toContain('reread={deviceListSeq} />');
  });
});

describe('Time Machine and the box on this computer', () => {
  const close = () => { dispose?.(); mount.remove(); dispose = undefined; };
  it('says the live payment state is left out only when the host found every store excluded', () => {
    setLanguagePref('da');
    const line = () => mount.querySelector('[data-help-section="new-box"] [data-help-live-store-backup]');
    show(() => <HelpPage localBox liveStoreBackup="excluded" />);
    expect(line()!.textContent).toBe(DA.helpBackupKept);
    close();
    // A store not there yet, or an exclusion refused: never said as left out.
    for (const found of ['not_yet', 'failed'] as const) {
      show(() => <HelpPage localBox liveStoreBackup={found} />);
      expect(line()!.textContent).toBe(DA.helpBackupNotKept);
      expect(line()!.textContent).not.toBe(DA.helpBackupKept);
      close();
    }
    // Not known yet, or a box elsewhere: nothing is said.
    show(() => <HelpPage localBox liveStoreBackup={null} />);
    expect(line()).toBeNull();
    close();
    show(() => <HelpPage liveStoreBackup="excluded" />);
    expect(line()).toBeNull();
  });

  it('the words: what new copies leave out, that older copies still hold it, and never restore', () => {
    expect(DA.helpBackupKept).toBe('Nye Time Machine-kopier tager ikke boksens aktuelle betalingstilstand med. Ældre kopier har den stadig. Gendan aldrig boksens mappe fra en backup.');
    expect(EN.helpBackupKept).toBe('New Time Machine copies leave out your box’s live payment state. Older copies still hold it. Never restore your box’s folder from a backup.');
    expect(DA.helpBackupNotKept).toBe('Time Machine kan stadig tage boksens aktuelle betalingstilstand med. Gendan aldrig boksens mappe fra en backup.');
    expect(EN.helpBackupNotKept).toBe('Time Machine may still copy your box’s live payment state. Never restore your box’s folder from a backup.');
  });

  // The exclusion makes only NEW copies safe: older snapshots still hold the live state, and a
  // restore in place on the same Mac can lose the channel's money. Every line on the subject
  // keeps "never restore", whatever Time Machine reports.
  it('every line on the box folder keeps never-restore, and the kept line says older copies still hold it', () => {
    expect(EN.helpBackupKept).toMatch(/^New Time Machine copies/);
    expect(EN.helpBackupKept).toContain('Older copies still hold it.');
    expect(DA.helpBackupKept).toMatch(/^Nye Time Machine-kopier/);
    expect(DA.helpBackupKept).toContain('Ældre kopier har den stadig.');
    for (const k of ['helpBackupKept', 'helpBackupNotKept', 'helpNewBox'] as const) {
      expect(EN[k], k).toMatch(/never restore/i);
      expect(DA[k], k).toMatch(/gendan .*aldrig|aldrig .*gendan|gendan den aldrig/i);
    }
    expect(EN.helpNewBox).toContain('not even on the same Mac');
    expect(DA.helpNewBox).toContain('heller ikke på samme Mac');
    expect(EN.obNeverRestoreFolderNote).toMatch(/never copy or restore/i);
    expect(EN.obNeverRestoreFolderNote).toMatch(/old copies/i);
    expect(DA.obNeverRestoreFolderNote).toMatch(/gendan aldrig/i);
    expect(DA.obNeverRestoreFolderNote).toMatch(/gamle kopier/i);
    // Nothing on the subject says a copy is now safe to restore.
    for (const s of [EN.helpBackupKept, EN.helpBackupNotKept, EN.helpNewBox, EN.obNeverRestoreFolderNote]) expect(s).not.toMatch(/\bsafe\b|you can restore|safe to restore/i);
    for (const s of [DA.helpBackupKept, DA.helpBackupNotKept, DA.helpNewBox, DA.obNeverRestoreFolderNote]) expect(s).not.toMatch(/sikker|du kan gendanne/i);
  });

  it('the page reads the host status, for the box on this computer only, and only on a Mac', () => {
    const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
    // Windows and Linux have no Time Machine: the host gives no state there, and the page passes none either.
    expect(shell).toContain('localBox={props.remote !== true && !isMobilePlatform()} liveStoreBackup={isMacOS() ? props.liveStoreBackup ?? null : null}');
    const rs = readFileSync(join(__dirname, '../src-tauri/src/backup_exclusion.rs'), 'utf8');
    expect(rs).toMatch(/#\[cfg\(not\(target_os = "macos"\)\)\]\npub\(crate\) fn protect\(_config: &Path, _workdir: Option<&Path>\) -> Option<Found> \{\n    None\n\}/);
    const app = readFileSync(join(__dirname, '../src/App.tsx'), 'utf8');
    expect(app).toContain('liveStoreBackup={status().live_store_backup ?? null}');
  });
});
