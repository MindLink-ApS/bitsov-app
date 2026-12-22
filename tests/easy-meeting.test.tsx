import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_LOCAL_SELF } from '../src/control/ownerApproval';
import { addRequest, addRequestToken, inviteText, readAddRequest, readInviteText } from '../src/control/addRequest';
import { personCode } from '../src/control/personCode';
import { petnameOf, resetContactsForTests, setPetname } from '../src/control/petnames';
import { resetSelfNamesForTests } from '../src/control/selfName';
import { resetSentInvitesForTests } from '../src/control/inviteJoin';
import type { InviteOwnAsk, InviteOwnAsked } from '../src/control/types';

// Two people on their own Macs meet: one copies a request, the other pastes it, both
// compare a code read aloud, each presses once with Touch ID, and nobody handles an id.

const BO = 'b0'.repeat(32);
const ANNA = 'a5'.repeat(32);
const ADDR = '203.0.113.5:9736';
const LINK = 'bitsov://invite/tok';
const EXPIRY = 1_900_000_000;

let dispose: (() => void) | undefined;
let mount: HTMLElement;
let copied: string[];
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const text = (s: string) => $(s)?.textContent?.trim() ?? '';
const press = (s: string) => $<HTMLButtonElement>(s)!.click();
const type = (s: string, value: string) => {
  const el = $<HTMLInputElement>(s)!;
  el.value = value; el.dispatchEvent(new Event('input', { bubbles: true }));
};
/** What a person sees without opening Details. */
const seen = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('details').forEach((d) => d.remove()); return c.textContent ?? ''; };

beforeEach(() => {
  copied = [];
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async (t) => { copied.push(t); });
});
afterEach(() => {
  dispose?.(); mount?.remove(); dispose = undefined;
  setLanguagePref('en'); resetContactsForTests(); resetSelfNamesForTests(); resetSentInvitesForTests(); localStorage.clear();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  delete (navigator as { share?: unknown }).share;
});

async function open(change: (s: ReturnType<typeof sampleSource>) => void = () => {}) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_LOCAL_INVITES] });
  source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
  source.inviteAddressMine = async () => ADDR;
  source.introductionMine = async () => { throw 'none'; };
  const ask = (asked: InviteOwnAsked, peer: string): InviteOwnAsk => ({ op_id: 'op', approval_message: 'm', asked, kind: asked.kind, peer, address: ADDR, expiry_unix: EXPIRY });
  source.inviteOwnAsk = vi.fn(async (r) => r.kind === 'create' ? ask({ kind: 'invite_create', terms: { invitee_pubkey: r.invitee, addr: r.addr, expiry_unix: EXPIRY } }, r.invitee)
    : r.kind === 'accept' ? ask({ kind: 'invite_accept', terms: { token: 'tok' } }, ANNA) : ask({ kind: 'invite_cancel', terms: { invite_id: r.invite_id } }, BO));
  source.inviteOwnApprove = vi.fn(async (_o: string, _m: string, asked: InviteOwnAsked) => asked.kind === 'invite_create'
    ? { kind: 'invite_create' as const, invite_id: 'i', invite_link: LINK, invitee: asked.terms.invitee_pubkey, expires_at_ms: EXPIRY * 1000 }
    : asked.kind === 'invite_accept' ? { kind: 'invite_accept' as const, inviter_pubkey: ANNA, addr: ADDR } : { kind: 'invite_cancel' as const, invite_id: 'i' });
  change(source);
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($('[data-track="new"]')).not.toBeNull());
  press('[data-track="new"]');
  await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toMatch(/^(Next|Videre)$/));
  await vi.waitFor(() => expect($<HTMLInputElement>('[data-addr]')!.value).toBe(ADDR));
  return source;
}
const ownCode = personCode(SAMPLE_OWN_ID)!;

describe('the one who wants in', () => {
  it('copies one text with their name and id, and sees their own code under it', async () => {
    await open();
    type('[data-own-name]', 'Bo');
    press('[data-own-request-copy]');
    await vi.waitFor(() => expect(text('[data-own-request-copied]')).toBe('Copied. Send it to them now.'));
    expect(readAddRequest(copied[0], ANNA)).toEqual({ ok: true, id: SAMPLE_OWN_ID.toLowerCase(), name: 'Bo' });
    expect(text('[data-new-track] [data-person-code="own"]')).toBe(ownCode);
    // The long id is folded away.
    expect(seen($('[data-new-track]')!)).not.toContain(SAMPLE_OWN_ID);
  });

  it('keeps the name on this device for next time', async () => {
    await open();
    type('[data-own-name]', 'Bo');
    dispose!(); mount.remove();
    await open();
    expect($<HTMLInputElement>('[data-own-name]')!.value).toBe('Bo');
  });
});

describe('the one who invites', () => {
  it('pastes the message, compares the code once, and sends one text', async () => {
    const source = await open();
    type('[data-own-name]', 'Anna');
    type('[data-invitee]', `Hej!\n${addRequest(BO, 'Bo')}`);
    expect(text('[data-meet-claim]')).toBe('They call themselves “Bo”. That is not confirmed.');
    expect($<HTMLInputElement>('[data-invitee-name]')!.value).toBe('Bo');
    expect($('[data-invitee]')).toBeNull();
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
    const confirm = $('[data-invite-own-confirm]')!;
    expect(text('[data-meet-compare]')).toBe('Ask Bo to read their code aloud. It must be this one:');
    expect(confirm.querySelector('[data-person-code]')!.textContent).toBe(personCode(BO));
    expect(text('[data-meet-proves]')).toContain('It does not say who is reading.');
    expect(seen(confirm)).not.toContain(BO);
    expect(confirm.querySelector('input[type="checkbox"]')).toBeNull();
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
    expect(text('[data-invite-own-approve]')).toBe('Same code: invite Bo with Touch ID');
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(text('[data-meet-ready]')).toBe('The invitation for Bo is ready.'));
    expect(text('[data-meet-send-only]')).toBe('Send it only to Bo. It works for nobody else.');
    expect(text('[data-invite-link] [data-person-code="own"]')).toBe(ownCode);
    expect(seen($('[data-invite-link]')!)).not.toContain(LINK);
    press('[data-invite-copy]');
    await vi.waitFor(() => expect(text('[data-invite-copied]')).toBe('Copied. Send it to Bo now.'));
    expect(readInviteText(copied[0])).toEqual({ invite: LINK, from: { id: SAMPLE_OWN_ID.toLowerCase(), name: 'Anna' } });
    // No share sheet in this web view: no button for one.
    expect($('[data-invite-share]')).toBeNull();
  });

  it('a code that differs stops it: nothing is approved and the paste is gone', async () => {
    const source = await open();
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-meet-differs]')).not.toBeNull());
    press('[data-meet-differs]');
    expect($('[data-invite-own-confirm]')).toBeNull();
    expect(text('[data-meet-stopped]')).toContain('Nothing was approved.');
    expect($<HTMLTextAreaElement>('[data-invitee]')!.value).toBe('');
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  });

  it('never keeps one person’s name for the next, and does not take a name already in use', async () => {
    setPetname('e'.repeat(64), 'Eva');
    await open();
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invitee-change]');
    type('[data-invitee]', addRequest(ANNA, 'Еva')); // a Cyrillic look-alike
    expect(text('[data-meet-claim]')).toContain('looks like a name you already use');
    expect($<HTMLInputElement>('[data-invitee-name]')!.value).toBe('');
    type('[data-invitee-name]', 'Eva');
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-meet-name-taken]')).not.toBeNull());
    expect($<HTMLButtonElement>('[data-invite-own-approve]')!.disabled).toBe(true);
  });

  it.each([
    [addRequest(BO, 'Bo').slice(0, -3), 'Part of the request is missing. Copy the whole message again.'],
    [addRequest(SAMPLE_OWN_ID, 'Me'), 'This is your own request. Paste theirs.'],
    [inviteText(LINK, ANNA, 'Anna'), 'This is an invitation. Paste it under “Accept an invitation”.'],
  ])('says what is wrong with a paste', async (pasted, words) => {
    await open();
    type('[data-invitee]', pasted);
    expect(text('[data-invitee-problem]')).toBe(words);
    expect($<HTMLButtonElement>('[data-invite-create-submit]')!.disabled).toBe(true);
  });

  it('offers the share sheet where there is one; closing it is no error', async () => {
    const share = vi.fn(async (_d: ShareData) => { throw Object.assign(new Error('x'), { name: 'AbortError' }); });
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    await open();
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect($('[data-invite-share]')).not.toBeNull());
    press('[data-invite-share]');
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0][0].text).toContain(LINK);
    await Promise.resolve();
    expect($('[data-invite-copied]')).toBeNull();
    share.mockImplementation(async () => { throw new Error('no'); });
    press('[data-invite-share]');
    await vi.waitFor(() => expect(text('[data-invite-copied]')).toBe('Sharing did not work here. Use the copy button.'));
  });
});

describe('the one who accepts', () => {
  const acceptUpTo = async (pasted: string, change?: Parameters<typeof open>[0]) => {
    const source = await open(change);
    type('[data-invite-token]', pasted);
    press('[data-invite-accept-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_accept"]')).not.toBeNull());
    return source;
  };

  it('pastes the message, compares the inviter’s code, and keeps them by name', async () => {
    const source = await acceptUpTo(inviteText(LINK, ANNA, 'Anna'));
    expect(source.inviteOwnAsk).toHaveBeenCalledWith({ kind: 'accept', invite: LINK });
    expect(text('[data-invite-own-confirm] [data-meet-claim]')).toBe('They call themselves “Anna”. That is not confirmed.');
    expect(text('[data-invite-own-confirm] [data-person-code]')).toBe(personCode(ANNA));
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(text('[data-redeemed-line]')).toContain('Anna is saved'));
    expect(petnameOf(ANNA)).toBe('Anna');
    expect($('[data-meet-write]')).toBeNull();
  });

  it('does not use a name the text ties to another id than the one the box states', async () => {
    await acceptUpTo(`${LINK}\n${addRequestToken(BO, 'Anna')}`);
    expect(text('[data-invite-own-confirm] [data-meet-claim]')).toBe('The request has no name in it.');
    expect($<HTMLInputElement>('[data-inviter-name]')!.value).toBe('');
    expect(text('[data-invite-own-confirm] [data-person-code]')).toBe(personCode(ANNA));
    expect($<HTMLButtonElement>('[data-invite-own-approve]')!.disabled).toBe(true);
  });

  it('says "You can write now" only when connected, with a session, a price, money and an approval; then opens the chat', async () => {
    const state = { session: false };
    await acceptUpTo(inviteText(LINK, ANNA, 'Anna'), (source) => {
      const peers = source.peers.bind(source);
      const approve = source.inviteOwnApprove;
      let done = false;
      source.inviteOwnApprove = async (...a) => { done = true; return approve(...a); };
      source.peers = async () => [...await peers(), ...(done ? [{ node_id: ANNA, addr: ADDR, label: null, connected: true, fingerprint: null, session: state.session }] : [])];
      source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: 1000, peer_age_secs: 1, max_routing_fee_msat: 1000, peer_stale: false });
      source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }) as never;
      state.session = true;
    });
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(text('[data-redeemed-next]')).toBe('You can write now.'), { timeout: 4000 });
    expect(text('[data-redeemed-line]')).toBe("You're connected with Anna.");
    press('[data-meet-write]');
    await vi.waitFor(() => expect($(`[data-track="peer:${ANNA}"]`)?.getAttribute('aria-current')).toBe('true'));
  });
});

it('in Danish: no id words, no phone words, on either side', async () => {
  setLanguagePref('da');
  await open();
  type('[data-invitee]', addRequest(BO, 'Bo'));
  press('[data-invite-create-submit]');
  await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
  expect(text('[data-invite-own-approve]')).toBe('Koden er ens: invitér Bo med Touch ID');
  const words = seen(mount.querySelector('.stream')!);
  expect(words).not.toMatch(/hextegn|node-id|ringer op/i);
  expect(words).toContain('Bed Bo læse sin kode højt. Den skal være den her:');
});
