import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_LOCAL_SELF } from '../src/control/ownerApproval';
import { addRequest, readInviteText } from '../src/control/addRequest';
import { resetContactsForTests } from '../src/control/petnames';
import { resetSelfNamesForTests } from '../src/control/selfName';
import { rc28Invites } from './helpers/rc28Invites';

// An invitation is the box's: it outlives the app, a phone call and a mistake. Nobody is locked out of
// inviting a person for as long as an old invitation lasts.

const BO = 'b0'.repeat(32), EVA = 'e7'.repeat(32), KIM = 'c1'.repeat(32), LIV = 'd2'.repeat(32);
let dispose: (() => void) | undefined;
let mount: HTMLElement;
let copied: string[];
let peers: unknown[];
let box: ReturnType<typeof rc28Invites>;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const text = (s: string) => $(s)?.textContent?.trim() ?? '';
const press = async (s: string) => { await vi.waitFor(() => expect($<HTMLButtonElement>(s)?.disabled).toBe(false)); $<HTMLButtonElement>(s)!.click(); };
const paste = async (value: string) => {
  await vi.waitFor(() => expect($('[data-meet-paste]')).not.toBeNull());
  const el = $<HTMLTextAreaElement>('[data-meet-paste]')!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true }));
};
/** Pasted onto the page itself, where no field stands. */
const paste2 = async (value: string) => {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { getData: () => value } });
  $('[data-meet-page]')!.dispatchEvent(e);
};
const quit = () => { dispose?.(); mount?.remove(); dispose = undefined; };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  copied = []; peers = []; box = rc28Invites();
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async (t) => { copied.push(t); });
});
afterEach(() => { quit(); vi.useRealTimers(); vi.restoreAllMocks(); setLanguagePref('en'); resetContactsForTests(); resetSelfNamesForTests(); localStorage.clear(); });

async function openApp() {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_LOCAL_INVITES] });
  source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
  source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true, device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  source.inviteAddressMine = async () => '203.0.113.5:9736';
  source.introductionMine = async () => { throw 'none'; };
  source.peers = async () => peers as never;
  Object.assign(source, box.host);
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await press('[data-track="new"]');
  await vi.waitFor(() => expect($('[data-meet-choice]')).not.toBeNull());
}
const confirm = (kind: string) => vi.waitFor(() => expect($(`[data-invite-own-confirm="${kind}"]`)).not.toBeNull());
const invite = async (id = BO, name = 'Bo') => { await press('[data-meet-job="paste"]'); await paste(addRequest(id, name)); };

it('the press goes on after a long talk on the phone: nothing is said, and one approval is signed', async () => {
  await openApp();
  await invite();
  await confirm('invite_create');
  await vi.advanceTimersByTimeAsync(7 * 60_000);
  expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull();
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect(text('[data-meet-ready]')).toBe('The invitation for Bo is ready.'));
  expect(box.signed).toHaveLength(1);
  expect($('[data-soft-error]')).toBeNull();
});

it.each([
  ['en', 'Invitations still open', 'Bo already has an open invitation from you. Send it again.'],
  ['da', 'Invitationer, der venter', 'Bo har allerede en åben invitation fra dig. Send den igen.'],
] as const)('after a restart before the copy the invitation is there, and its link can be copied (%s)', async (lang, title, line) => {
  setLanguagePref(lang);
  await openApp();
  await invite();
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
  quit();
  await openApp();
  await vi.waitFor(() => expect(text('[data-meet-choice] h3')).toBe(title));
  expect(text('[data-meet-open] span')).toMatch(/^Bo · /);
  await press('[data-meet-open-show]');
  await vi.waitFor(() => expect(text('[data-meet-ready]')).toBe(line));
  await press('[data-invite-copy]');
  await vi.waitFor(() => expect(copied).toHaveLength(1));
  expect(readInviteText(copied[0]).invite).toBe('bitsov://invite/tokinv-1');
  // Showing and copying ask the box nothing.
  expect(box.ops).toHaveLength(1);
});

it('a paste for someone who has an open invitation shows that one; a new one is one press, then the two approvals', async () => {
  await openApp();
  await invite();
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
  quit();
  await openApp();
  await invite();
  await vi.waitFor(() => expect(text('[data-meet-ready]')).toContain('already has an open invitation'));
  expect($('[data-soft-error]')).toBeNull();
  await press('[data-meet-remake]');
  await confirm('invite_cancel');
  expect(text('[data-meet-remake-next]')).toBe('Then the app asks about a new one.');
  expect(box.signed).toHaveLength(1);
  await press('[data-invite-own-approve]');
  await confirm('invite_create');
  expect(text('[data-meet-saved-as]')).toBe('Saved as Bo');
  // Asked, not made: the new one has its own approval.
  expect(box.signed).toHaveLength(2);
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect(text('[data-meet-ready]')).toBe('The invitation for Bo is ready.'));
  await press('[data-invite-copy]');
  await vi.waitFor(() => expect(copied).toHaveLength(1));
  expect(readInviteText(copied[0]).invite).toBe('bitsov://invite/tokinv-2');
});

it('an open invitation keeps its name, also after someone else stood in the form: a new one asks for no name', async () => {
  await openApp();
  await invite();
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
  await press('[data-meet-back]');
  // Eva's request is read and left; then Bo's open invitation is shown, and made anew.
  await vi.waitFor(() => expect($('[data-meet-open]')).not.toBeNull());
  await press('[data-meet-open-show]');
  await paste2(addRequest(EVA, 'Eva'));
  await confirm('invite_create');
  await press('[data-meet-back]');
  await press('[data-meet-open-show]');
  await vi.waitFor(() => expect(text('[data-meet-ready]')).toContain('Bo'));
  await press('[data-meet-remake]');
  await confirm('invite_cancel');
  await press('[data-invite-own-approve]');
  await confirm('invite_create');
  expect(text('[data-meet-saved-as]')).toBe('Saved as Bo');
  expect($('[data-saved-name]')).toBeNull();
});

it('leaving the question about a new one keeps the old one, and a plain cancel later makes nothing', async () => {
  await openApp();
  await invite();
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
  await press('[data-meet-back]');
  await press('[data-meet-open-show]');
  await press('[data-meet-remake]');
  await confirm('invite_cancel');
  await press('[data-invite-own-back]');
  await vi.waitFor(() => expect(text('[data-meet-ready]')).toContain('Bo'));
  await press('[data-invite-own-cancel]');
  await confirm('invite_cancel');
  expect($('[data-meet-remake-next]')).toBeNull();
  // The same question again: the box was asked about it once.
  expect(box.ops).toHaveLength(2);
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-invite-cancelled]')).not.toBeNull());
  await vi.advanceTimersByTimeAsync(200);
  expect($('[data-invite-own-confirm]')).toBeNull();
  await press('[data-meet-back]');
  await vi.waitFor(() => expect($('[data-meet-choice]')).not.toBeNull());
  expect($('[data-meet-open]')).toBeNull();
});

it('Cancel and Next ask the box nothing new; a fourth person says how long to wait, in Danish', async () => {
  setLanguagePref('da');
  await openApp();
  await invite();
  for (let i = 0; i < 4; i++) {
    await confirm('invite_create');
    await press('[data-invite-own-back]');
    await press('[data-invite-create-submit]');
  }
  await confirm('invite_create');
  expect(box.ops).toHaveLength(1);
  for (const [id, name] of [[EVA, 'Eva'], [KIM, 'Kim'], [LIV, 'Liv']] as const) {
    await press('[data-meet-back]');
    await invite(id, name);
    if (id !== LIV) await confirm('invite_create');
  }
  await vi.waitFor(() => expect(text('[data-soft-error="invite-create-error"]')).toContain('Din boks har for mange åbne spørgsmål. Vent op til fem minutter, og prøv igen.'));
  expect(box.ops).toHaveLength(3);
  // Five minutes later the same press works.
  await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000);
  await press('[data-invite-create-submit]');
  await confirm('invite_create');
});

it('someone who has joined is not among those still waiting', async () => {
  await openApp();
  await invite();
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
  quit();
  peers = [{ node_id: BO, addr: '0.0.0.0:0', label: null, connected: true, fingerprint: 'abababab', session: true }];
  await openApp();
  await vi.advanceTimersByTimeAsync(200);
  expect($('[data-meet-open]')).toBeNull();
});

it('a new invitation in place of an old one whose cancel answer was lost: only the check, no second act, until the box says', async () => {
  let lose = false;
  const approve = box.host.inviteOwnApprove;
  box.host.inviteOwnApprove = async (...a) => {
    if (lose) throw { code: 'invite_unknown', message: 'We do not know whether the invite was cancelled.' };
    return approve(...a);
  };
  await openApp();
  await invite();
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
  await press('[data-meet-back]');
  await press('[data-meet-open-show]');
  await press('[data-meet-remake]');
  await confirm('invite_cancel');
  // The cancel's answer is lost: the box may or may not have taken the invitation back.
  lose = true;
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-invite-lost="invite_cancel"]')).not.toBeNull());
  await vi.advanceTimersByTimeAsync(100);
  // No new invitation is asked for, and no other act on it is offered.
  expect(box.ops.filter((o) => o.ask.kind === 'invite_create')).toHaveLength(1);
  for (const act of ['[data-meet-remake]', '[data-invite-own-cancel]', '[data-meet-open-show]', '[data-invite-own-approve]']) expect($(act), act).toBeNull();
  expect($('[data-invite-check]')).not.toBeNull();
});
