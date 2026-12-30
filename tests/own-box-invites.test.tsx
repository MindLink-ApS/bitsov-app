import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_LOCAL_SELF } from '../src/control/ownerApproval';
import type { InviteOwnAsk, InviteOwnAsked } from '../src/control/types';
import { petnameOf } from '../src/control/petnames';
import { decideKnownLater, forgetInvite, invitePending, knownUndecided, notReachedSinceInvite, rememberInvite, resetSentInvitesForTests } from '../src/control/inviteJoin';
import vectors from './fixtures/person-code.json';

// A Mac that runs its own box (node #821): invite, accept and cancel are each one
// signed approval of this Mac. The first press asks the box to state the act; the
// person sees exactly its signed node, address and end; the second press signs it
// (Touch ID). No spending window is asked for, and an edit drops what was stated.

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); });
let statusAgain: () => void = () => {};
const B = 'b'.repeat(64);
const D = 'd'.repeat(64);
const ADDR = '203.0.113.5:9735';
const EXPIRY = 1_900_000_000;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const text = (s: string) => $(s)?.textContent?.trim() ?? '';
const type = (s: string, value: string) => {
  const input = $<HTMLInputElement>(s)!;
  input.value = value; input.dispatchEvent(new Event('input', { bubbles: true }));
};
const ask = (asked: InviteOwnAsked, peer: string, address: string): InviteOwnAsk =>
  ({ op_id: 'op-inv', approval_message: `signed ${asked.kind}`, asked, kind: asked.kind, peer, address, expiry_unix: EXPIRY });

function setup(caps: string[], registered = true, localOwner = true, adjust?: (source: ReturnType<typeof sampleSource>) => void) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: caps });
  // Node #820: whether this start of the box took this Mac as its owner device.
  source.deviceKeys = async () => ({ device_approvals: localOwner ? 'enabled' : 'seed_password_not_typed', owner_device_count: 1, owner_device_root: true,
    owner_key_cooldown_until: null, local_owner_device: localOwner, device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  source.deviceKeyStatus = async () => (registered ? { state: 'registered', fingerprint: 'AB' } : { state: 'none' }) as never;
  source.spendStatus = async () => ({ state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 }) as never;
  source.spendRequest = vi.fn(async () => { throw new Error('no spending window is asked for an invite'); }) as never;
  source.inviteCreate = vi.fn(async () => { throw new Error('the owner-only route is not used'); }) as never;
  source.inviteRedeem = vi.fn(async () => { throw new Error('the owner-only route is not used'); }) as never;
  source.inviteOwnAsk = vi.fn(async (request) => request.kind === 'create'
    ? ask({ kind: 'invite_create', terms: { invitee_pubkey: request.invitee, addr: request.addr, expiry_unix: EXPIRY } }, request.invitee, request.addr)
    : request.kind === 'accept'
      ? ask({ kind: 'invite_accept', terms: { token: 'tok' } }, D, ADDR)
      : ask({ kind: 'invite_cancel', terms: { invite_id: request.invite_id } }, B, ADDR));
  source.inviteOwnApprove = vi.fn(async (_op: string, _m: string, asked: InviteOwnAsked) => asked.kind === 'invite_create'
    ? { kind: 'invite_create' as const, invite_id: 'inv-1', invite_link: 'bitsov://invite/tok', invitee: asked.terms.invitee_pubkey, expires_at_ms: EXPIRY * 1000 }
    : asked.kind === 'invite_accept' ? { kind: 'invite_accept' as const, inviter_pubkey: D, addr: ADDR }
      : { kind: 'invite_cancel' as const, invite_id: asked.terms.invite_id });
  adjust?.(source);
  mount = document.createElement('div'); document.body.appendChild(mount);
  // Each status read hands a new answer with the same box id.
  const [read, setRead] = createSignal({ id: SAMPLE_OWN_ID });
  statusAgain = () => setRead({ id: SAMPLE_OWN_ID });
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={read().id} firstRun={<span />} />, mount);
  return source;
}
const OWN = [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_LOCAL_INVITES];
/** Opens + New and pastes what a friend sent; a box that takes no signed invites has both forms there at once. */
const openNew = async (pasted: string | null = B) => {
  await vi.waitFor(() => expect($('[data-track="new"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-track="new"]')!.click();
  await vi.waitFor(() => expect($('[data-meet-job="paste"], [data-old-box]')).not.toBeNull());
  if ($('[data-old-box]')) return;
  $<HTMLButtonElement>('[data-meet-job="paste"]')!.click();
  if (pasted !== null) type('[data-meet-paste]', pasted);
};

it('own box: create shows the signed node, address and end, then Touch ID on the next press', async () => {
  const source = setup(OWN);
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Bo');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull());
  expect(source.inviteOwnAsk).toHaveBeenCalledWith({ kind: 'create', invitee: B, addr: ADDR, hours: 72 });
  expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  expect(text('[data-invite-own-peer]')).toBe(B);
  expect(text('[data-invite-own-lines]')).toContain(ADDR);
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/tok'));
  expect(source.inviteOwnApprove).toHaveBeenCalledTimes(1);
  expect(vi.mocked(source.inviteOwnApprove).mock.calls[0]![2]).toEqual({ kind: 'invite_create', terms: { invitee_pubkey: B, addr: ADDR, expiry_unix: EXPIRY } });
  expect(source.spendRequest).not.toHaveBeenCalled();
  expect(source.inviteCreate).not.toHaveBeenCalled();
  // Cancel is its own stated act and its own approval.
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(true);
  $<HTMLButtonElement>('[data-invite-own-cancel]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_cancel"]')).not.toBeNull());
  expect(text('[data-invite-own-peer]')).toBe(B);
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-cancelled]')).not.toBeNull());
  // A proven cancel: this device waits for nobody, and no later connection is a join through it.
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(false);
  expect($('[data-invite-link]')).toBeNull();
  expect(source.inviteOwnApprove).toHaveBeenCalledTimes(2);
  // Back in the chat with them, nothing of the cancelled invite holds back the
  // "invite needed" line and its button (the composer reads exactly these three).
  expect(knownUndecided(SAMPLE_OWN_ID, B)).toBe(false);
  expect(notReachedSinceInvite(SAMPLE_OWN_ID, B)).toBe(false);
});

it('a cancelled invite leaves nothing behind: not its record, not its open "did the box have them" question', () => {
  resetSentInvitesForTests();
  rememberInvite(SAMPLE_OWN_ID, B, 'Kim', Date.now() + 60_000, { made: Date.now(), present: false });
  decideKnownLater(SAMPLE_OWN_ID, B, 'sent', Date.now());
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(true);
  expect(knownUndecided(SAMPLE_OWN_ID, B)).toBe(true);
  forgetInvite(SAMPLE_OWN_ID, B);
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(false);
  expect(knownUndecided(SAMPLE_OWN_ID, B)).toBe(false);
  expect(notReachedSinceInvite(SAMPLE_OWN_ID, B)).toBe(false);
});

it('own box: an edit after the box stated the invite drops it; nothing is signed', async () => {
  const source = setup(OWN);
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Bo');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
  // The fields are folded while the box's statement stands; opening them drops it.
  $<HTMLButtonElement>('[data-meet-edit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).toBeNull());
  expect(source.inviteOwnApprove).not.toHaveBeenCalled();
});

it('own box: accept shows the inviter and address the box will sign, then accepts on the next press', async () => {
  const source = setup(OWN);
  await openNew('bitsov://invite/tok');
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_accept"]')).not.toBeNull());
  expect(text('[data-invite-own-peer]')).toBe(D);
  // Someone already kept under a name: that name stands, on one line.
  expect(text('[data-meet-saved-as]')).toBe('Saved as Gamma VM');
  expect(text('[data-invite-own-lines]')).toContain(ADDR);
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-redeemed]')).not.toBeNull());
  expect(source.inviteRedeem).not.toHaveBeenCalled();
});

it('a box without signed invites (today) keeps the window route; nothing is asked of the box', async () => {
  const source = setup([OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF]);
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Approve first'));
  expect(source.inviteOwnAsk).not.toHaveBeenCalled();
});

it('own box: an act that failed after approval is not retried; the next press asks anew', async () => {
  const source = setup(OWN);
  source.inviteOwnApprove = vi.fn(async () => { throw { code: 'invite_not_done', message: 'No invite was made. Press again to ask your box anew.' }; }) as never;
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Bo');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect(text('[data-invite-create]')).toContain('No invite was made'));
  expect($('[data-invite-own-confirm]')).toBeNull();
  expect(source.inviteOwnApprove).toHaveBeenCalledTimes(1);
  expect(source.inviteOwnAsk).toHaveBeenCalledTimes(1);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect(source.inviteOwnAsk).toHaveBeenCalledTimes(2));
});

it('over the link (phone or remote Mac) a box that takes invites only locally offers no invite actions', async () => {
  const source = setup(OWN);
  dispose?.(); mount.remove();
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready remote error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($('[data-track="new"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-track="new"]')!.click();
  await vi.waitFor(() => expect($('[data-invite-on-box]')).not.toBeNull());
  expect($('[data-invite-create]')).toBeNull();
  expect($('[data-invite-redeem]')).toBeNull();
});

/** A phone or a Mac over the link, on Welcome, to a box that takes invites only from its own computer. */
const overTheLink = async (caps: () => Promise<void> = async () => {}) => {
  const source = setup(OWN);
  dispose?.(); mount.remove();
  source.peers = async () => [] as never;
  const overview = source.nodeOverview;
  source.nodeOverview = async () => { await caps(); return overview(); };
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready remote error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($('[data-welcome-meet="added"]')).not.toBeNull());
  return source;
};
const ON_THE_BOX = 'Inviting someone and accepting an invite are done on the computer that runs your box.';

it('over the link: once the box said it takes no code here, Welcome does not offer "I have a code or link"', async () => {
  await overTheLink();
  await vi.waitFor(() => expect($('[data-welcome-meet="paste"]')).toBeNull());
  // The way that works from here stays, and its page says where an invitation is accepted.
  expect($('[data-welcome-meet="added"]')).not.toBeNull();
  $<HTMLButtonElement>('[data-welcome-meet="added"]')!.click();
  await vi.waitFor(() => expect(text('[data-invite-on-box]')).toBe(ON_THE_BOX));
  expect($('[data-meet-paste]')).toBeNull();
});

it('on the box’s own computer Welcome keeps "I have a code or link"', async () => {
  const source = setup(OWN);
  dispose?.(); mount.remove();
  source.peers = async () => [] as never;
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($('[data-welcome-meet="paste"]')).not.toBeNull());
  await new Promise((done) => setTimeout(done, 50));
  expect($('[data-welcome-meet="paste"]')).not.toBeNull();
});

it('over the link: pressed before the box said what it takes, the page goes back once it is known', async () => {
  let answer: () => void = () => {};
  const known = new Promise<void>((done) => { answer = done; });
  await overTheLink(() => known);
  // Not known yet: the button is still there, and a press is put right once the box has answered.
  await vi.waitFor(() => expect($('[data-welcome-meet="paste"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-welcome-meet="paste"]')!.click();
  await vi.waitFor(() => expect($('[data-meet-page]')).not.toBeNull());
  answer();
  await vi.waitFor(() => expect(text('[data-invite-on-box]')).toBe(ON_THE_BOX));
  // The page that could not take a code is closed, and the choices are back.
  expect($('[data-meet-page="choose"]')).not.toBeNull();
  expect($('[data-meet-paste]')).toBeNull();
  // Read out where the reader was put: why the page closed is the line they land on.
  await vi.waitFor(() => expect(document.activeElement).toBe($('[data-invite-on-box]')));
});

it('over the link: who sends their own request is told where the answer goes', async () => {
  await overTheLink();
  await new Promise((done) => setTimeout(done, 50));
  $<HTMLButtonElement>('[data-welcome-meet="added"]')!.click();
  await vi.waitFor(() => expect($('[data-own-request-copy]')).not.toBeNull());
  await vi.waitFor(() => expect(text('[data-invite-on-box]')).toBe(ON_THE_BOX));
  expect($('[data-meet-paste]')).toBeNull();
});

it('own box: the stated invite stays up while the box status is read again and again', async () => {
  const source = setup(OWN);
  source.inviteAddressMine = async () => ADDR as never;
  await openNew();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull());
  for (let i = 0; i < 3; i++) { statusAgain(); await new Promise((done) => setTimeout(done, 20)); }
  expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull();
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/tok'));
  expect(source.inviteOwnApprove).toHaveBeenCalledTimes(1);
});

it('own box started without this Mac as its owner device: no signed invite is attempted; the box says why', async () => {
  const source = setup(OWN, true, false);
  source.inviteCreate = vi.fn(async () => { throw Object.assign(new Error('x'), { code: 'owner_only', message: 'Your box was started without this Mac as its owner device. Start your box again from this Mac to make or accept invites here.' }); }) as never;
  await openNew();
  await vi.waitFor(() => expect($('[data-old-box]')).not.toBeNull());
  // What was pasted while the app was still finding out is kept.
  if ($('[data-invitee]')) type('[data-invitee]', B);
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await new Promise((done) => setTimeout(done, 50));
  expect(source.inviteOwnAsk).not.toHaveBeenCalled();
  expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  expect($('[data-invite-own-confirm]')).toBeNull();
});

// An approval never shows another person than it signs: an answer of the box that comes late
// is used only while the form is unchanged, and only about the person asked for.
const E = 'e7'.repeat(32);
/** Holds each answer until the test lets it through. */
const slow = <T extends (...args: never[]) => Promise<unknown>>(real: T) => {
  const waiting: (() => void)[] = [];
  const held = vi.fn(async (...args: Parameters<T>) => { await new Promise<void>((go) => waiting.push(go)); return real(...args); });
  return { held: held as unknown as T, calls: held, let: (i: number) => waiting[i]() };
};
const settle = () => new Promise((done) => setTimeout(done, 30));

it.each([
  ['another person was put in', () => { $<HTMLButtonElement>('[data-invitee-change]')!.click(); type('[data-invitee]', E); }],
  ['the address was changed', () => type('[data-addr]', '198.51.100.9:9736')],
  ['it was changed and changed back', () => { type('[data-addr]', '198.51.100.9:9736'); type('[data-addr]', ADDR); }],
])('own box, create: the box’s late answer is dropped when %s', async (_what, change) => {
  const source = setup(OWN);
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  const held = slow(source.inviteOwnAsk);
  source.inviteOwnAsk = held.held;
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect(held.calls).toHaveBeenCalledTimes(1));
  change();
  held.let(0);
  await settle();
  expect($('[data-invite-own-confirm]')).toBeNull();
  expect(source.inviteOwnApprove).not.toHaveBeenCalled();
});

it('own box, accept: the late answer about one invitation is dropped when another was pasted', async () => {
  const source = setup(OWN);
  const held = slow(source.inviteOwnAsk);
  source.inviteOwnAsk = held.held;
  await openNew('bitsov://invite/first');
  await vi.waitFor(() => expect(held.calls).toHaveBeenCalledTimes(1));
  type('[data-invite-token]', 'bitsov://invite/other');
  held.let(0);
  await settle();
  expect($('[data-invite-own-confirm]')).toBeNull();
  expect(source.inviteOwnApprove).not.toHaveBeenCalled();
});

it('own box: a statement about someone else than was asked for is refused', async () => {
  const source = setup(OWN);
  const real = source.inviteOwnAsk;
  source.inviteOwnAsk = vi.fn(async (r) => ({ ...await real(r), peer: E }));
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect(mount.textContent).toContain('The box answered about someone else. Nothing was approved.'));
  expect($('[data-invite-own-confirm]')).toBeNull();
  expect(source.inviteOwnApprove).not.toHaveBeenCalled();
});

it('own box: while Touch ID is up, the name stands folded and is the one kept with the invitation', async () => {
  localStorage.removeItem('bitsov.invites.sent.v1');
  const source = setup(OWN);
  const held = slow(source.inviteOwnApprove);
  source.inviteOwnApprove = held.held;
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Bo');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect(held.calls).toHaveBeenCalledTimes(1));
  // The name stands folded with the statement: there is nothing to type it into.
  expect($('[data-invitee-name]')).toBeNull();
  held.let(0);
  await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/tok'));
  const sent = JSON.stringify(JSON.parse(localStorage.getItem('bitsov.invites.sent.v1') ?? '{}'));
  expect(sent).toContain('"name":"Bo"');
});

it('own box: an id pasted with spaces around it is the same person, as the box reads it', async () => {
  const source = setup(OWN);
  const real = source.inviteOwnAsk;
  // The box states the id as it reads it: trimmed.
  source.inviteOwnAsk = vi.fn(async (r) => ({ ...await real(r), peer: B }));
  await openNew(`  ${B}\n`);
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull());
  expect(mount.textContent).not.toContain('The box answered about someone else');
});

it('own box: an approval whose answer was lost never says nothing was made; reading the box settles it and shows the link', async () => {
  const source = setup(OWN);
  source.inviteOwnApprove = vi.fn(async () => { throw { code: 'invite_unknown', message: 'We do not know whether the invite was made. Check again before you make a new one.' }; }) as never;
  source.inviteOwnSettle = vi.fn(async (_op: string, asked: InviteOwnAsked) => ({ kind: 'invite_create' as const, invite_id: 'inv-9', invite_link: 'bitsov://invite/listed',
    invitee: asked.kind === 'invite_create' ? asked.terms.invitee_pubkey : B, expires_at_ms: EXPIRY * 1000 })) as never;
  await openNew();
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Bo');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-lost="invite_create"]')).not.toBeNull());
  expect(mount.textContent).toContain('We do not know whether the invitation was made.');
  expect(mount.textContent).not.toContain('No invite was made');
  $<HTMLButtonElement>('[data-invite-check]')!.click();
  await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/listed'));
  expect(source.inviteOwnSettle).toHaveBeenCalledWith('op-inv', { kind: 'invite_create', terms: { invitee_pubkey: B, addr: ADDR, expiry_unix: EXPIRY } }, { peer: B, address: ADDR, expiry_unix: EXPIRY, invite: '-' });
  expect(source.inviteOwnApprove).toHaveBeenCalledTimes(1);
  expect($('[data-invite-lost]')).toBeNull();
});

// Contacts not read yet are not a yes, on the box's own approval as on the plain route: the first list
// asked for after the act decides, and being on it decides nothing (the act lists them itself).
const peer = (id: string, shape: { connected?: boolean; session?: boolean }) =>
  ({ node_id: id, addr: '0.0.0.0:0', label: null, connected: false, fingerprint: 'abababab', session: false, ...shape });
/** Contacts reads answer only when the test lets them. */
function holdPeers() {
  const waiting: ((v: unknown) => void)[] = [];
  const hold = (source: ReturnType<typeof sampleSource>) => { source.peers = (() => new Promise((done) => waiting.push(done))) as never; };
  return { hold, answer: (list: unknown[]) => waiting.splice(0).forEach((done) => done(list)) };
}

it.each([
  ['listed by the accept itself', {}, true],
  ['listed with a session: reached before', { session: true }, false],
  ['connected', { connected: true }, false],
] as const)('own box: an invite accepted before the contacts were read: the inviter is %s', async (_who, shape, notReached) => {
  resetSentInvitesForTests();
  const { hold, answer } = holdPeers();
  setup(OWN, true, true, hold);
  await openNew('bitsov://invite/tok');
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_accept"]')).not.toBeNull());
  if ($('[data-inviter-name]')) type('[data-inviter-name]', 'Anna');
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-redeemed]')).not.toBeNull());
  // Nothing is claimed until a list is there: not "already known", not "not reached".
  expect(notReachedSinceInvite(SAMPLE_OWN_ID, D)).toBe(false);
  answer([peer(D, shape)]);
  await vi.waitFor(() => expect(notReachedSinceInvite(SAMPLE_OWN_ID, D)).toBe(notReached));
});

it.each([
  ['not listed', null, true],
  ['listed by the invitation itself', {}, true],
  ['listed with a session: reached before', { session: true }, false],
] as const)('own box: an invitation made before the contacts were read: the person is %s', async (_who, shape, notReached) => {
  resetSentInvitesForTests();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { hold, answer } = holdPeers();
    setup(OWN, true, true, hold);
    await openNew();
    await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
      type('[data-invitee-name]', 'Bo');
    type('[data-addr]', ADDR);
    $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
    await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
    await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/tok'));
    expect(notReachedSinceInvite(SAMPLE_OWN_ID, B)).toBe(false);
    // The regular read asks again after the act; every held read gets the list now.
    await vi.advanceTimersByTimeAsync(16_000);
    answer(shape ? [peer(B, shape)] : []);
    await vi.waitFor(() => expect(notReachedSinceInvite(SAMPLE_OWN_ID, B)).toBe(notReached));
  } finally { vi.useRealTimers(); }
}, 20_000);

it('own box: the confirmation shows the person code the Touch ID sheet shows; the whole id under Details', async () => {
  // A shared vector: the host puts the same code on the Touch ID sheet (own_invite::person_code).
  const c = vectors.cases.find((v) => v.code !== null && /^[0-9a-f]{64}$/.test(v.id) && new Set(v.id).size > 4)!;
  setup(OWN);
  await openNew(c.id);
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_create"]')).not.toBeNull());
  expect(text('[data-invite-own-confirm] [data-person-code]')).toBe(c.code);
  expect($('[data-invite-own-full]')!.hasAttribute('open')).toBe(false);
  expect($('[data-invite-own-full] [data-invite-own-peer]')!.textContent).toBe(c.id);
});

it('own box: a cancel whose answer was lost, where the box shows the invite was used just before, says so', async () => {
  const F = 'f5'.repeat(32);
  const source = setup(OWN);
  await openNew(F);
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Sasha');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-link]')).not.toBeNull());
  source.inviteOwnApprove = vi.fn(async () => { throw { code: 'invite_unknown', message: 'We do not know whether the invite was cancelled. Check again.' }; }) as never;
  source.inviteOwnSettle = vi.fn(async () => ({ kind: 'invite_used' as const, invite_id: 'inv-1', invitee: F })) as never;
  $<HTMLButtonElement>('[data-invite-own-cancel]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_cancel"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-lost="invite_cancel"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-check]')!.click();
  await vi.waitFor(() => expect($('[data-invite-used]')).not.toBeNull());
  expect(text('[data-invite-used]')).toBe('Sasha used the invitation in time and is now your contact.');
  expect($('[data-invite-cancelled]')).toBeNull();
  expect($('[data-invite-link]')).toBeNull();
  expect(vi.mocked(source.inviteOwnSettle).mock.calls[0]![0]).toBe('op-inv');
  // Another invitation opened: the line about Sasha's is not said beside it.
  const G = 'a7'.repeat(32);
  source.invitesOpen = vi.fn(async () => [{ invite_id: 'inv-9', invite_link: 'bitsov://invite/other', invitee: G, addr: ADDR, expires_at_ms: Date.now() + 3_600_000 }]) as never;
  $<HTMLButtonElement>('[data-meet-back]')!.click();
  await vi.waitFor(() => expect($('[data-meet-open-show]')).not.toBeNull());
  $<HTMLButtonElement>('[data-meet-open-show]')!.click();
  await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/other'));
  expect($('[data-invite-used]')).toBeNull();
});

it('a cancel proven after the page moved on to another invitation forgets the cancelled one, by what was signed, and leaves the shown one', async () => {
  resetSentInvitesForTests();
  const G = 'a7'.repeat(32);
  const source = setup(OWN);
  await openNew(B);
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Bo');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-link]')).not.toBeNull());
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(true);
  // The cancel's answer is lost.
  source.inviteOwnApprove = vi.fn(async () => { throw { code: 'invite_unknown', message: 'We do not know whether the invite was cancelled. Check again.' }; }) as never;
  $<HTMLButtonElement>('[data-invite-own-cancel]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_cancel"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-lost="invite_cancel"]')).not.toBeNull());
  // Meanwhile another open invitation is opened from the list.
  source.invitesOpen = vi.fn(async () => [{ invite_id: 'inv-9', invite_link: 'bitsov://invite/other', invitee: G, addr: ADDR, expires_at_ms: Date.now() + 3_600_000 }]) as never;
  $<HTMLButtonElement>('[data-meet-back]')!.click();
  await vi.waitFor(() => expect($('[data-meet-open="inv-9"] [data-meet-open-show]')).not.toBeNull());
  $<HTMLButtonElement>('[data-meet-open="inv-9"] [data-meet-open-show]')!.click();
  // The check proves the cancel.
  source.inviteOwnSettle = vi.fn(async () => ({ kind: 'invite_cancel' as const, invite_id: 'inv-1' })) as never;
  await vi.waitFor(() => expect($('[data-invite-check]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-check]')!.click();
  await vi.waitFor(() => expect($('[data-invite-lost]')).toBeNull());
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(false);
  await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/other'));
  expect($('[data-invite-cancelled]')).toBeNull();
});

it('a cancel forgets only the invite it cancelled: a newer one for the same person stays', () => {
  resetSentInvitesForTests();
  rememberInvite(SAMPLE_OWN_ID, B, 'Kim', EXPIRY * 1000 + 3_600_000, { made: Date.now(), present: false });
  forgetInvite(SAMPLE_OWN_ID, B, EXPIRY * 1000);
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(true);
  forgetInvite(SAMPLE_OWN_ID, B, EXPIRY * 1000 + 3_600_000);
  expect(invitePending(SAMPLE_OWN_ID, B)).toBe(false);
});

it('an invitation used before its cancel, proven while another invitation is shown: the join and the typed name are kept; only the line waits', async () => {
  resetSentInvitesForTests();
  const F = 'f6'.repeat(32);
  const G = 'a8'.repeat(32);
  const source = setup(OWN);
  await openNew(F);
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Next'));
  type('[data-invitee-name]', 'Noor');
  type('[data-addr]', ADDR);
  $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-link]')).not.toBeNull());
  expect(invitePending(SAMPLE_OWN_ID, F)).toBe(true);
  source.inviteOwnApprove = vi.fn(async () => { throw { code: 'invite_unknown', message: 'We do not know whether the invite was cancelled. Check again.' }; }) as never;
  $<HTMLButtonElement>('[data-invite-own-cancel]')!.click();
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_cancel"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect($('[data-invite-lost="invite_cancel"]')).not.toBeNull());
  // Another invitation is opened from the list before the check.
  source.invitesOpen = vi.fn(async () => [{ invite_id: 'inv-9', invite_link: 'bitsov://invite/other', invitee: G, addr: ADDR, expires_at_ms: Date.now() + 3_600_000 }]) as never;
  $<HTMLButtonElement>('[data-meet-back]')!.click();
  await vi.waitFor(() => expect($('[data-meet-open="inv-9"] [data-meet-open-show]')).not.toBeNull());
  $<HTMLButtonElement>('[data-meet-open="inv-9"] [data-meet-open-show]')!.click();
  source.inviteOwnSettle = vi.fn(async () => ({ kind: 'invite_used' as const, invite_id: 'inv-1', invitee: F })) as never;
  await vi.waitFor(() => expect($('[data-invite-check]')).not.toBeNull());
  $<HTMLButtonElement>('[data-invite-check]')!.click();
  await vi.waitFor(() => expect($('[data-invite-lost]')).toBeNull());
  // The record and the name follow the act.
  expect(invitePending(SAMPLE_OWN_ID, F)).toBe(false);
  expect(petnameOf(F)).toBe('Noor');
  // What is drawn depends on what stands there: the other invitation, without the line.
  await vi.waitFor(() => expect(text('[data-invite-link] details code')).toBe('bitsov://invite/other'));
  expect($('[data-invite-used]')).toBeNull();
});

it('own box, accept: an answer that lands after another invitation was pasted still names the inviter, and draws nothing over the new one', async () => {
  resetSentInvitesForTests();
  const H = 'c9'.repeat(32);
  const source = setup(OWN, true, true, (s) => {
    s.inviteOwnAsk = vi.fn(async () => ask({ kind: 'invite_accept', terms: { token: 'tok' } }, H, ADDR)) as never;
  });
  const sign = slow(async () => ({ kind: 'invite_accept' as const, inviter_pubkey: H, addr: ADDR }));
  source.inviteOwnApprove = sign.held as never;
  await openNew('bitsov://invite/tok');
  await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_accept"]')).not.toBeNull());
  if (!$('[data-inviter-name]')) $<HTMLButtonElement>('[data-meet-rename]')!.click();
  type('[data-inviter-name]', 'Ines');
  $<HTMLButtonElement>('[data-invite-own-approve]')!.click();
  await vi.waitFor(() => expect(sign.calls).toHaveBeenCalledTimes(1));
  // While Touch ID is up, the person goes back and pastes another invitation.
  $<HTMLButtonElement>('[data-meet-back]')!.click();
  await vi.waitFor(() => expect($('[data-meet-job="paste"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-meet-job="paste"]')!.click();
  type('[data-meet-paste]', 'bitsov://invite/other');
  await settle();
  sign.let(0);
  await settle();
  // The accept was done: the name typed for it is kept.
  expect(petnameOf(H)).toBe('Ines');
  // Nothing about it is drawn over the invitation now on the page.
  expect($('[data-redeemed]')).toBeNull();
});
