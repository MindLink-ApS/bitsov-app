import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_LOCAL_SELF } from '../src/control/ownerApproval';
import { addRequest, inviteText } from '../src/control/addRequest';
import { HOME_RANGES, PRIVATE_RANGE } from '../src/control/inviteAddress';
import { TAILSCALE_LOOK_MS } from '../src/control/TailscaleHelp';
import type { ContactReach, TailscaleState } from '../src/control/source';
import { edges } from './helpers/ipv4Range';
import { resetContactsForTests } from '../src/control/petnames';
import { resetSelfNamesForTests } from '../src/control/selfName';
import { resetSentInvitesForTests } from '../src/control/inviteJoin';

// Two Macs that are not on one wifi need Tailscale. The app sees whether this Mac has it and whether it is
// on, says the one thing to press, and goes on by itself. A stand-in host answers; nothing real is opened.

const BO = 'b0'.repeat(32), ANNA = 'a5'.repeat(32);
const SHARED = `${edges(PRIVATE_RANGE).last}:9736`, HOME = `${edges(HOME_RANGES[2]).last}:9736`;
let dispose: (() => void) | undefined;
let mount: HTMLElement;
let mac: { tailscale: TailscaleState | null; address: string | null; card: string | null; reach: ContactReach | null };
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const text = (s: string) => $(s)?.textContent?.trim() ?? '';
const press = (s: string) => $<HTMLButtonElement>(s)!.click();
const type = (s: string, value: string) => { const el = $<HTMLInputElement>(s)!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
const look = () => vi.advanceTimersByTimeAsync(TAILSCALE_LOOK_MS + 50);

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); mac = { tailscale: null, address: null, card: null, reach: 'silent' }; });
afterEach(() => {
  dispose?.(); mount?.remove(); dispose = undefined; vi.useRealTimers(); vi.restoreAllMocks();
  setLanguagePref('en'); resetContactsForTests(); resetSelfNamesForTests(); resetSentInvitesForTests(); localStorage.clear();
});

async function meet(pasted: string, inviter = SHARED) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_LOCAL_INVITES] });
  source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
  source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true, device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  source.introductionMine = async () => { if (!mac.card) throw 'none'; return { endpoint: mac.card } as never; };
  source.inviteAddressMine = vi.fn(async () => mac.address);
  source.tailscaleState = vi.fn(async () => mac.tailscale);
  source.contactReach = vi.fn(async () => mac.reach);
  source.tailscaleOpenApp = vi.fn(async () => {});
  source.tailscaleOpenDownload = vi.fn(async () => {});
  source.inviteOwnAsk = vi.fn(async (r) => (r.kind === 'create'
    ? { op_id: 'o', approval_message: 'm', kind: 'invite_create', asked: { kind: 'invite_create', terms: { invitee_pubkey: r.invitee, addr: r.addr, expiry_unix: 1_900_000_000 } }, peer: r.invitee, address: r.addr, expiry_unix: 1_900_000_000 }
    : { op_id: 'o', approval_message: 'm', kind: 'invite_accept', asked: { kind: 'invite_accept', terms: { token: 't' } }, peer: ANNA, address: inviter, expiry_unix: 1_900_000_000 }) as never);
  source.inviteOwnApprove = vi.fn(async () => ({ kind: 'invite_accept', inviter_pubkey: ANNA, addr: inviter }) as never);
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($('[data-track="new"]')).not.toBeNull());
  press('[data-track="new"]');
  await vi.waitFor(() => expect($('[data-meet-job="paste"]')).not.toBeNull());
  press('[data-meet-job="paste"]');
  type('[data-meet-paste]', pasted);
  return source;
}
const invite = () => meet(addRequest(BO, 'Bo'));

it.each([
  ['en', 'Get Tailscale, so your two Macs can find each other.', ['Get Tailscale', 'I have installed it']],
  ['da', 'Hent Tailscale, så jeres to Macs kan finde hinanden.', ['Hent Tailscale', 'Jeg har installeret det']],
] as const)('not installed: one line why, the page, and a look again (%s)', async (lang, why, buttons) => {
  setLanguagePref(lang);
  mac.tailscale = 'missing';
  const source = await invite();
  await vi.waitFor(() => expect(text('[data-tailscale="missing"] p')).toBe(why));
  expect([...mount.querySelectorAll('[data-tailscale] button')].map((b) => b.textContent)).toEqual(buttons);
  // No empty address to fill in, and no greyed button without a word: what to press stands alone.
  expect($('[data-addr]')!.closest('details:not([open])')).not.toBeNull();
  expect($('[data-invite-create-submit]')).toBeNull();
  // Nothing opens by itself.
  expect(source.tailscaleOpenDownload).not.toHaveBeenCalled();
  press('[data-ts-get]');
  expect(source.tailscaleOpenDownload).toHaveBeenCalledTimes(1);
  expect(source.tailscaleOpenDownload).toHaveBeenCalledWith();
  press('[data-ts-installed]');
  await vi.waitFor(() => expect($('[data-ts-said="unseen"]')).not.toBeNull());
  mac.tailscale = 'off';
  press('[data-ts-installed]');
  await vi.waitFor(() => expect($('[data-tailscale="off"]')).not.toBeNull());
  expect($('[data-ts-said]')).toBeNull();
});

it.each([['en', 'Open Tailscale'], ['da', 'Åbn Tailscale']] as const)('off: one button; when it is on the address is filled in and the invitation goes on by itself (%s)', async (lang, open) => {
  setLanguagePref(lang);
  mac.tailscale = 'off';
  const source = await invite();
  await vi.waitFor(() => expect(text('[data-ts-open]')).toBe(open));
  press('[data-ts-open]');
  expect(source.tailscaleOpenApp).toHaveBeenCalledTimes(1);
  expect(source.tailscaleOpenApp).toHaveBeenCalledWith();
  await look();
  expect(source.inviteOwnAsk).not.toHaveBeenCalled();
  mac.tailscale = 'on'; mac.address = SHARED;
  await look();
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
  expect(source.inviteOwnAsk).toHaveBeenCalledTimes(1);
  expect(source.inviteOwnAsk).toHaveBeenCalledWith({ kind: 'create', invitee: BO, addr: SHARED, hours: 72 });
  expect($('[data-tailscale]')).toBeNull();
  // Asked, not approved; and nobody looks any more.
  expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  const looks = vi.mocked(source.tailscaleState).mock.calls.length;
  await look();
  expect(source.tailscaleState).toHaveBeenCalledTimes(looks);
});

it('notices at once when the person comes back from the other app', async () => {
  mac.tailscale = 'missing';
  await invite();
  await vi.waitFor(() => expect($('[data-tailscale="missing"]')).not.toBeNull());
  mac.tailscale = 'off';
  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => expect($('[data-tailscale="off"]')).not.toBeNull(), { timeout: 500 });
});

it('on: nothing is said about it, and nobody looked: the address was there', async () => {
  mac.tailscale = 'on'; mac.address = SHARED;
  const source = await invite();
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
  expect(mount.querySelector('[data-meet-page]')!.textContent).not.toContain('Tailscale is not on');
  expect($('[data-tailscale]')).toBeNull();
  expect(source.tailscaleState).not.toHaveBeenCalled();
});

it.each([null, 'on'] as const)('no address and nothing to say about Tailscale (%s): the address is asked for as before', async (state) => {
  mac.tailscale = state;
  await invite();
  await vi.waitFor(() => expect(text('[data-meet-address-why]')).toBe('The app does not know your box’s address. Type it here.'));
  expect($('[data-tailscale]')).toBeNull();
  expect($('[data-addr]')!.closest('details:not([open])')).toBeNull();
});

it.each(['missing', 'off'] as const)('on the same wifi nothing waits for Tailscale (%s): one press goes on with the home address', async (state) => {
  mac.tailscale = state; mac.card = HOME;
  const source = await invite();
  await vi.waitFor(() => expect(text('[data-meet-address-why]')).toBe('On the same wifi? Press Next. Otherwise choose one of the two:'));
  expect($<HTMLButtonElement>('[data-invite-create-submit]')!.disabled).toBe(false);
  press('[data-invite-create-submit]');
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
  expect(source.inviteOwnAsk).toHaveBeenCalledWith({ kind: 'create', invitee: BO, addr: HOME, hours: 72 });
});

it('an address the person types is theirs, also when Tailscale comes on', async () => {
  mac.tailscale = 'off';
  const source = await invite();
  await vi.waitFor(() => expect($('[data-tailscale="off"]')).not.toBeNull());
  type('[data-addr]', HOME);
  mac.tailscale = 'on'; mac.address = SHARED;
  await look();
  expect($<HTMLInputElement>('[data-addr]')!.value).toBe(HOME);
  expect(source.inviteOwnAsk).not.toHaveBeenCalled();
  press('[data-invite-create-submit]');
  await vi.waitFor(() => expect(source.inviteOwnAsk).toHaveBeenCalledWith(expect.objectContaining({ addr: HOME })));
});

const PUBLIC = '203.0.113.5:9736';
const openSelf = (open: boolean) => { const d = $<HTMLDetailsElement>('[data-meet-address-self]')!; d.open = open; d.dispatchEvent(new Event('toggle')); };

it.each([
  ['en', 'missing', null, 'Your friend’s Mac must be able to find yours. Choose one of the two:', 'Write the address yourself'],
  ['da', 'missing', null, 'Din vens Mac skal kunne finde din. Vælg en af de to:', 'Skriv adressen selv'],
  ['da', 'off', null, 'Din vens Mac skal kunne finde din. Vælg en af de to:', 'Skriv adressen selv'],
  ['da', 'missing', HOME, 'Er I på samme wifi, så tryk Videre. Ellers vælg en af de to:', 'Skriv adressen selv'],
] as const)('Tailscale and an own address stand as equals (%s, %s, %s)', async (lang, state, card, why, own) => {
  setLanguagePref(lang);
  mac.tailscale = state; mac.card = card;
  await invite();
  await vi.waitFor(() => expect($('[data-tailscale]')).not.toBeNull());
  expect(text('[data-meet-address-why]')).toBe(why);
  expect(text('[data-meet-address-self] > summary')).toBe(own);
  // Neither is the one to press.
  expect($('[data-tailscale] .primary')).toBeNull();
  expect($('[data-meet-address-self] > summary')!.classList.contains('as-button')).toBe(true);
});

it('choosing to write the address puts Tailscale away; closing again brings it back, but not over what is written', async () => {
  mac.tailscale = 'missing';
  const source = await invite();
  await vi.waitFor(() => expect($('[data-tailscale]')).not.toBeNull());
  openSelf(true);
  expect($('[data-tailscale]')).toBeNull();
  expect(text('[data-meet-address-why]')).toBe('The app does not know your box’s address. Type it here.');
  openSelf(false);
  expect($('[data-tailscale]')).not.toBeNull();
  openSelf(true);
  type('[data-addr]', PUBLIC);
  openSelf(false);
  await look();
  expect($('[data-tailscale]')).toBeNull();
  press('[data-invite-create-submit]');
  await vi.waitFor(() => expect(source.inviteOwnAsk).toHaveBeenCalledWith(expect.objectContaining({ addr: PUBLIC })));
});

it('an address set on the box goes straight on: no word about Tailscale, and nobody looks for it', async () => {
  mac.tailscale = 'missing'; mac.card = PUBLIC;
  const source = await invite();
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
  expect(source.inviteOwnAsk).toHaveBeenCalledWith(expect.objectContaining({ addr: PUBLIC }));
  expect(source.tailscaleState).not.toHaveBeenCalled();
  expect($('[data-tailscale]')).toBeNull();
});

it.each([
  ['en', 'Your Mac must be on and awake for your friend to reach it. The address may change.'],
  ['da', 'Din Mac skal være tændt og vågen, når din ven vil nå den. Adressen kan skifte.'],
] as const)('a public address says what it takes, before the approval (%s)', async (lang, line) => {
  setLanguagePref(lang);
  mac.card = PUBLIC;
  await invite();
  await vi.waitFor(() => expect(text('[data-invite-own-confirm] [data-meet-public]')).toBe(line));
});

it('an address on a private network says nothing of the kind, and neither does an invitation from someone else', async () => {
  mac.address = SHARED;
  await invite();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull());
  expect($('[data-meet-public]')).toBeNull();
  dispose!(); mount.remove();
  await meet(inviteText('bitsov://invite/tok', ANNA, 'Anna'), PUBLIC);
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_accept"]')).not.toBeNull());
  expect($('[data-meet-public]')).toBeNull();
});

it('says so when the app or the page did not open', async () => {
  mac.tailscale = 'off';
  const source = await invite();
  await vi.waitFor(() => expect($('[data-ts-open]')).not.toBeNull());
  source.tailscaleOpenApp = async () => { throw 'could not open it'; };
  press('[data-ts-open]');
  await vi.waitFor(() => expect(text('[data-ts-said="app"]')).toBe('Tailscale did not open. Open it from Applications.'));
  mac.tailscale = 'missing';
  await look();
  expect($('[data-ts-said]')).toBeNull();
  source.tailscaleOpenDownload = async () => { throw 'could not open it'; };
  press('[data-ts-get]');
  await vi.waitFor(() => expect(text('[data-ts-said="page"]')).toContain('tailscale.com/download'));
});

const accepted = async (inviter = SHARED) => {
  const source = await meet(inviteText('bitsov://invite/tok', ANNA, 'Anna'), inviter);
  await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
  press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-redeemed]')).not.toBeNull());
  return source;
};

it('after an accept: off here is said with its button; on, the question is about the other side and the network', async () => {
  mac.tailscale = 'off';
  const source = await accepted();
  await vi.waitFor(() => expect($('[data-redeemed] [data-ts-open]')).not.toBeNull());
  mac.tailscale = 'on';
  await look();
  expect($('[data-tailscale]')).toBeNull();
  await vi.advanceTimersByTimeAsync(30_000);
  // Nobody tries their computer before the box had its minute.
  expect(source.contactReach).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(40_000);
  expect(text('[data-redeemed-line]')).toBe('Your Mac cannot reach Anna’s Mac.');
  // The likely cause first (their Mac asleep or BitSov closed), then the network.
  expect(text('[data-redeemed-next]')).toBe('Is Anna’s Mac on and awake, and is BitSov open? Then your box keeps trying by itself.');
  expect([...document.querySelectorAll('[data-redeemed-also]')].slice(0, 2).map((e) => e.textContent)).toEqual([
    'You must be on the same Tailscale network. Have you accepted the invitation to it?',
    'Check that Tailscale is on at Anna’s, or sign in to Tailscale again.',
  ]);
  // Only the person is named; the address is the box's.
  expect(source.contactReach).toHaveBeenCalledWith(ANNA);
  mac.reach = 'no_box';
  await vi.advanceTimersByTimeAsync(21_000);
  expect(text('[data-redeemed-next]')).toBe('Their Mac answers. Is BitSov open at Anna’s?');
  expect($('[data-redeemed-also]')).toBeNull();
});

const STUCK = 'Their Mac answers, but your boxes do not find each other.';
const answering = async () => {
  mac.tailscale = 'on'; mac.reach = 'answers';
  const source = await accepted();
  await vi.advanceTimersByTimeAsync(66_000);
  expect(text('[data-redeemed-next]')).toBe('Their Mac answers. Your box tries again by itself.');
  return source;
};

it('their Mac answers and nothing more comes: after three minutes the way to a new invitation stands there', async () => {
  await answering();
  await vi.advanceTimersByTimeAsync(150_000);
  expect(text('[data-redeemed-line]')).not.toBe(STUCK);
  await vi.advanceTimersByTimeAsync(55_000);
  expect(text('[data-redeemed-line]')).toBe(STUCK);
  expect(text('[data-redeemed-next]')).toBe('Ask Anna for a new invitation.');
  // Asking is the message with the own id; the answer goes in on the same page.
  press('[data-redeemed-ask]');
  await vi.waitFor(() => expect($('[data-own-request-copy]')).not.toBeNull());
  expect($('[data-meet-paste]')).not.toBeNull();
});

it('and a new invitation can be pasted from there', async () => {
  const source = await answering();
  await vi.advanceTimersByTimeAsync(205_000);
  press('[data-redeemed-paste]');
  await vi.waitFor(() => expect($('[data-meet-paste]')).not.toBeNull());
  type('[data-meet-paste]', inviteText('bitsov://invite/new', ANNA, 'Anna'));
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_accept"]')).not.toBeNull());
  expect(source.inviteOwnAsk).toHaveBeenLastCalledWith({ kind: 'accept', invite: 'bitsov://invite/new' });
});

it('the three minutes are counted from the answer, and start over when it changes', async () => {
  await answering();
  await vi.advanceTimersByTimeAsync(120_000);
  mac.reach = 'silent';
  await vi.advanceTimersByTimeAsync(21_000);
  expect(text('[data-redeemed-line]')).toBe('Your Mac cannot reach Anna’s Mac.');
  mac.reach = 'answers';
  await vi.advanceTimersByTimeAsync(160_000);
  expect(text('[data-redeemed-next]')).toBe('Their Mac answers. Your box tries again by itself.');
  await vi.advanceTimersByTimeAsync(50_000);
  expect(text('[data-redeemed-line]')).toBe(STUCK);
});

it('a Mac that slept did not wait: the time without a look does not count', async () => {
  await answering();
  await vi.advanceTimersByTimeAsync(20_000);
  // Asleep: the clock goes on, and nothing is looked at.
  vi.setSystemTime(Date.now() + 30 * 60_000);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(text('[data-redeemed-next]')).toBe('Their Mac answers. Your box tries again by itself.');
  await vi.advanceTimersByTimeAsync(200_000);
  expect(text('[data-redeemed-line]')).toBe(STUCK);
});

it('after an accept on the same wifi nobody looks for Tailscale', async () => {
  mac.tailscale = 'missing';
  const source = await accepted(HOME);
  await look();
  expect(source.tailscaleState).not.toHaveBeenCalled();
  expect($('[data-tailscale]')).toBeNull();
});
