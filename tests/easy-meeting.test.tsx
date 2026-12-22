import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_LOCAL_SELF } from '../src/control/ownerApproval';
import { addRequest, addRequestToken, inviteText, readAddRequest, readInviteText, rememberOwnName } from '../src/control/addRequest';
import { HOME_RANGES, PRIVATE_RANGE } from '../src/control/inviteAddress';
import { edges } from './helpers/ipv4Range';
import { personCode } from '../src/control/personCode';
import { petnameOf, resetContactsForTests, setPetname, verifyState } from '../src/control/petnames';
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
/** One more status answer from the same box. */
let status: () => void = () => {};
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

type Job = 'added' | 'add' | 'accept';
const pick = async (job: Job) => {
  await vi.waitFor(() => expect($(`[data-meet-job="${job}"]`)).not.toBeNull());
  press(`[data-meet-job="${job}"]`);
  await vi.waitFor(() => expect($('[data-meet-title]')).not.toBeNull());
};
async function open(job: Job | null = 'add', change: (s: ReturnType<typeof sampleSource>) => void = () => {}) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_LOCAL_INVITES] });
  source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
  source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true, device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  source.inviteAddressMine = async () => ADDR;
  source.introductionMine = async () => { throw 'none'; };
  const ask = (asked: InviteOwnAsked, peer: string): InviteOwnAsk => ({ op_id: 'op', approval_message: 'm', asked, kind: asked.kind, peer, address: ADDR, expiry_unix: EXPIRY });
  source.inviteOwnAsk = vi.fn(async (r) => r.kind === 'create' ? ask({ kind: 'invite_create', terms: { invitee_pubkey: r.invitee, addr: r.addr, expiry_unix: EXPIRY } }, r.invitee)
    : r.kind === 'accept' ? ask({ kind: 'invite_accept', terms: { token: 'tok' } }, ANNA) : ask({ kind: 'invite_cancel', terms: { invite_id: r.invite_id } }, BO));
  source.inviteOwnApprove = vi.fn(async (_o: string, _m: string, asked: InviteOwnAsked) => asked.kind === 'invite_create'
    ? { kind: 'invite_create' as const, invite_id: 'i', invite_link: LINK, invitee: asked.terms.invitee_pubkey, expires_at_ms: EXPIRY * 1000 }
    : asked.kind === 'invite_accept' ? { kind: 'invite_accept' as const, inviter_pubkey: ANNA, addr: ADDR } : { kind: 'invite_cancel' as const, invite_id: 'i' });
  change(source);
  const [read, setRead] = createSignal({ id: SAMPLE_OWN_ID });
  status = () => { setRead({ id: SAMPLE_OWN_ID }); };
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={read().id} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($('[data-track="new"]')).not.toBeNull());
  press('[data-track="new"]');
  await vi.waitFor(() => expect($('[data-meet-choice]')).not.toBeNull());
  if (job) await pick(job);
  if (job === 'add') {
    await vi.waitFor(() => expect(text('[data-invite-create-submit]')).toMatch(/^(Next|Videre)$/));
    await vi.waitFor(() => expect($<HTMLInputElement>('[data-addr]')!.value).toBe($('[data-meet-address-why]') ? '' : ADDR));
  }
  return source;
}
const ownCode = personCode(SAMPLE_OWN_ID)!;

describe('one job at a time', () => {
  const fields = () => ['[data-own-request-copy]', '[data-invite-create]', '[data-invite-redeem]'].filter((f) => $(f) !== null);

  it('starts with three rows and nothing else to fill in', async () => {
    await open(null);
    const rows = [...mount.querySelectorAll<HTMLButtonElement>('[data-meet-job]')];
    expect(rows.map((r) => r.textContent)).toEqual(['I want a friend to add me', 'A friend sent me a request', 'A friend sent me an invitation']);
    expect(fields()).toEqual([]);
    expect([...mount.querySelectorAll('[data-meet-page] input, [data-meet-page] textarea')].filter((el) => !el.closest('details:not([open])'))).toEqual([]);
    // Named for a screen reader; each row is a plain button, so Tab and Enter work.
    const nav = $('[data-meet-choice]')!;
    expect(document.getElementById(nav.getAttribute('aria-labelledby')!)!.textContent).toBe('What would you like to do?');
    expect(nav.querySelectorAll('ul > li > button[type="button"]')).toHaveLength(3);
    expect(rows.every((r) => r.tabIndex === 0)).toBe(true);
  });

  it('has one heading: the page’s, then the job’s name', async () => {
    await open(null);
    const h1 = () => [...mount.querySelectorAll('.track h1')].map((h) => h.textContent);
    expect(h1()).toEqual(['Start something']);
    for (const [job, title] of [['added', 'Get added by someone'], ['add', 'Add someone'], ['accept', 'Accept an invitation']] as const) {
      await pick(job);
      expect(h1()).toEqual([title]);
      expect([...mount.querySelectorAll('[data-meet-page] h2')].map((h) => h.textContent)).toEqual([]);
      press('[data-meet-back]');
    }
  });

  it.each([['added', '[data-own-request-copy]'], ['add', '[data-invite-create]'], ['accept', '[data-invite-redeem]']] as const)('%s shows only itself, moves the reader there, and goes back to its row', async (job, field) => {
    await open(null);
    await pick(job);
    expect(fields()).toEqual([field]);
    await vi.waitFor(() => expect(document.activeElement).toBe($('[data-meet-title]')));
    press('[data-meet-back]');
    await vi.waitFor(() => expect(document.activeElement).toBe($(`[data-meet-job="${job}"]`)));
    expect(fields()).toEqual([]);
  });

  const paste = (at: string, value: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => value } });
    $(at)!.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('takes a paste to the job it belongs to, from any field', async () => {
    await open('add');
    expect(paste('[data-invitee]', inviteText(LINK, ANNA, 'Anna'))).toBe(true);
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('[data-invite-token]')!.value).toContain(LINK));
    expect(text('[data-meet-moved]')).toBe('That is an invitation, so we opened the right place for it.');
    expect(paste('[data-invite-token]', addRequest(BO, 'Bo'))).toBe(true);
    await vi.waitFor(() => expect(text('[data-meet-claim]')).toContain('Bo'));
    expect(text('[data-meet-moved]')).toBe('That is a request, so we opened the right place for it.');
    press('[data-meet-back]');
    await pick('added');
    expect(paste('[data-own-name]', addRequest(BO, 'Bo'))).toBe(true);
    await vi.waitFor(() => expect($('[data-invitee-read]')).not.toBeNull());
    // Anything else is an ordinary paste.
    expect(paste('[data-invitee-name]', 'Bo Berg')).toBe(false);
  });

  it('also when the text arrives without a paste event, and straight from the choice', async () => {
    await open('add');
    type('[data-invitee]', inviteText(LINK, ANNA, 'Anna'));
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('[data-invite-token]')!.value).toContain(LINK));
    press('[data-meet-back]');
    await vi.waitFor(() => expect($('[data-meet-choice]')).not.toBeNull());
    expect(paste('[data-meet-job="added"]', addRequest(BO, 'Bo'))).toBe(true);
    await vi.waitFor(() => expect(text('[data-meet-claim]')).toContain('Bo'));
    expect($('[data-meet-moved]')).toBeNull();
  });
});

describe('what is shown only when it matters', () => {
  const shown = (s: string) => { const el = $(s); return !!el && !el.closest('details:not([open])'); };

  it('a good address of the app’s own stays under Details, with how long it lasts and the port', async () => {
    await open('add');
    type('[data-invitee]', addRequest(BO, 'Bo'));
    expect($('[data-meet-address-why]')).toBeNull();
    expect(shown('[data-addr]')).toBe(false);
    expect(shown('[data-invite-create] select')).toBe(false);
    expect(seen($('[data-invite-create]')!)).not.toMatch(/9736|port|Valid for/);
  });

  it.each([
    ['none', null, 'The app does not know your box’s address. Type it here.'],
    ['one for the same home', '10.0.0.5:9736', 'Your friend must be in the same home. Else type another address.'],
  ])('asks for the address with the reason when the app has %s', async (_which, card, why) => {
    await open(null, (source) => {
      source.inviteAddressMine = async () => null;
      if (card) source.introductionMine = async () => ({ endpoint: card }) as never;
    });
    await pick('add');
    await vi.waitFor(() => expect(text('[data-meet-address-why]')).toBe(why));
    expect(shown('[data-addr]')).toBe(true);
    // Typing does not move the field.
    const field = $<HTMLInputElement>('[data-addr]')!;
    type('[data-addr]', '203.0.113.9:9736');
    expect($('[data-addr]')).toBe(field);
  });

  it('keeps the code up while the box is read again and again: two people take their time on the phone', async () => {
    const source = await open('add');
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
    const panel = $('[data-invite-own-confirm]');
    const address = source.inviteAddressMine = vi.fn(async () => ADDR);
    // The app reads its status every few seconds: a new answer, the same box.
    for (let i = 0; i < 3; i++) { status(); await new Promise((done) => setTimeout(done, 20)); }
    expect($('[data-invite-own-confirm]')).toBe(panel);
    expect(address).not.toHaveBeenCalled();
  });

  it('folds what is answered to one line while the code is up, and opens it again', async () => {
    const source = await open('add');
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
    expect(text('[data-meet-answered] span')).toBe('Bo · 3 days');
    expect($('[data-invite-create-submit]')).toBeNull();
    expect($('[data-invitee-name]')).toBeNull();
    press('[data-meet-edit]');
    expect($('[data-invite-own-confirm]')).toBeNull();
    expect($<HTMLInputElement>('[data-invitee-name]')!.value).toBe('Bo');
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  });

  it('the owner’s own Mac has no line about the box’s owner', async () => {
    await open(null);
    await vi.waitFor(() => expect(mount.textContent).not.toContain('Invitations need a yes'));
  });
});

describe('the one who wants in', () => {
  it('copies one text with their name and id, and sees their own code under it', async () => {
    await open('added');
    type('[data-own-name]', 'Bo');
    press('[data-own-request-copy]');
    await vi.waitFor(() => expect(text('[data-own-request-copied]')).toBe('Copied. Send it to them now.'));
    expect(readAddRequest(copied[0], ANNA)).toEqual({ ok: true, id: SAMPLE_OWN_ID.toLowerCase(), name: 'Bo' });
    expect(text('[data-new-track] [data-person-code="own"]')).toBe(ownCode);
    // The long id is folded away.
    expect(seen($('[data-new-track]')!)).not.toContain(SAMPLE_OWN_ID);
  });

  it('keeps the name on this device for next time', async () => {
    await open('added');
    type('[data-own-name]', 'Bo');
    dispose!(); mount.remove();
    await open('added');
    expect($<HTMLInputElement>('[data-own-name]')!.value).toBe('Bo');
  });
});

describe('the one who invites', () => {
  it('pastes the message, compares the code once, and sends one text', async () => {
    rememberOwnName(SAMPLE_OWN_ID, 'Anna');
    const source = await open();
    type('[data-invitee]', `Hej!\n${addRequest(BO, 'Bo')}`);
    expect(text('[data-meet-claim]')).toBe('They call themselves “Bo”. That is not confirmed.');
    expect($<HTMLInputElement>('[data-invitee-name]')!.value).toBe('Bo');
    expect($('[data-invitee]')).toBeNull();
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
    const confirm = $('[data-invite-own-confirm]')!;
    expect(text('[data-meet-compare]')).toBe('Ask Bo to read all three groups aloud. They must be these:');
    expect(confirm.querySelector('[data-person-code]')!.textContent).toBe(personCode(BO));
    expect(text('[data-meet-proves]')).toContain('It does not say who is reading.');
    expect(seen(confirm)).not.toContain(BO);
    expect(confirm.querySelector('input[type="checkbox"]')).toBeNull();
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
    expect(text('[data-invite-own-approve]')).toBe('The code matches, approve with Touch ID');
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(text('[data-meet-ready]')).toBe('The invitation for Bo is ready.'));
    // Only what is left to do: the form is gone, and what happens next is said.
    expect($('[data-invite-create-submit]')).toBeNull();
    expect(text('[data-meet-next-news]')).toBe('You will be told here when Bo has joined.');
    expect(text('[data-meet-send-only]')).toBe('Send it only to Bo. It works for nobody else.');
    expect(text('[data-invite-link] [data-person-code="own"]')).toBe(ownCode);
    expect(seen($('[data-invite-link]')!)).not.toContain(LINK);
    press('[data-invite-copy]');
    await vi.waitFor(() => expect(text('[data-invite-copied]')).toBe('Copied. Send it to Bo now.'));
    expect(readInviteText(copied[0])).toEqual({ invite: LINK, from: { id: SAMPLE_OWN_ID.toLowerCase(), name: 'Anna' } });
    // No share sheet in this web view: no button for one.
    expect($('[data-invite-share]')).toBeNull();
  });

  it.each([
    ['the shared private range', `${edges(PRIVATE_RANGE).last}:9736`, 'Bo must be on the same private network as you, such as Tailscale.'],
    ['a public address', '203.0.113.5:9736', null],
    ['the same home', `${edges(HOME_RANGES[0]).last}:9736`, null],
  ])('says who can use the invitation only for %s', async (_which, address, line) => {
    await open('add', (source) => {
      const ask = source.inviteOwnAsk;
      // The box states the address it signs: that one counts, not the field.
      source.inviteOwnAsk = async (r) => ({ ...await ask(r), address });
    });
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
    expect($('[data-meet-same-net]')?.textContent ?? null).toBe(line);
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

describe('an approval never shows another person than it signs', () => {
  const EVA = 'e7'.repeat(32);
  /** Holds each answer of the box until the test lets it through. */
  const slow = <T extends (...args: never[]) => Promise<unknown>>(real: T) => {
    const waiting: (() => void)[] = [];
    const held = vi.fn(async (...args: Parameters<T>) => { await new Promise<void>((go) => waiting.push(go)); return real(...args); });
    return { held: held as unknown as T, calls: held, let: (i: number) => waiting[i]() };
  };
  const settle = () => new Promise((done) => setTimeout(done, 30));

  it.each([
    ['another person was pasted', () => { press('[data-invitee-change]'); type('[data-invitee]', addRequest(EVA, 'Eva')); }],
    ['the address was changed', () => type('[data-addr]', '198.51.100.9:9736')],
    ['how long it lasts was changed', () => { const el = $<HTMLSelectElement>('[data-invite-create] select')!; el.value = '24'; el.dispatchEvent(new Event('change', { bubbles: true })); }],
    ['it was changed and changed back', () => { type('[data-addr]', '198.51.100.9:9736'); type('[data-addr]', ADDR); }],
    ['the job was left', () => press('[data-meet-back]')],
  ])('create: the box’s late answer is dropped when %s', async (_what, change) => {
    const source = await open('add');
    const ask = slow(source.inviteOwnAsk);
    source.inviteOwnAsk = ask.held;
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect(ask.calls).toHaveBeenCalledTimes(1));
    change();
    ask.let(0);
    await settle();
    expect($('[data-invite-own-confirm]')).toBeNull();
    if ($('[data-meet-choice]')) await pick('add');
    expect($('[data-invite-own-confirm]')).toBeNull();
    // The next press asks for what stands there now.
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-invite-create-submit]')!.disabled).toBe(false));
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  });

  it('accept: the late answer about one invitation is dropped when another was pasted', async () => {
    const source = await open('accept');
    const ask = slow(source.inviteOwnAsk);
    source.inviteOwnAsk = ask.held;
    await vi.waitFor(() => expect(text('[data-invite-accept-submit]')).toBe('Next'));
    type('[data-invite-token]', inviteText(LINK, ANNA, 'Anna'));
    press('[data-invite-accept-submit]');
    await vi.waitFor(() => expect(ask.calls).toHaveBeenCalledTimes(1));
    type('[data-invite-token]', inviteText('bitsov://invite/other', EVA, 'Eva'));
    ask.let(0);
    await settle();
    expect($('[data-invite-own-confirm]')).toBeNull();
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  });

  it('refuses a statement about someone else than was asked for', async () => {
    const source = await open('add', (s) => {
      const real = s.inviteOwnAsk;
      s.inviteOwnAsk = async (r) => ({ ...await real(r), peer: EVA });
    });
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect(text('[data-soft-error="invite-create-error"]')).toContain('The box answered about someone else. Nothing was approved.'));
    expect($('[data-invite-own-confirm]')).toBeNull();
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
  });

  it('while Touch ID is up, a paste of someone else does not put their name on the invitation being made', async () => {
    const source = await open('add');
    const approve = slow(source.inviteOwnApprove);
    source.inviteOwnApprove = approve.held;
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(approve.calls).toHaveBeenCalledTimes(1));
    press('[data-meet-back]');
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => addRequest(EVA, 'Eva') } });
    $('[data-meet-job="add"]')!.dispatchEvent(paste);
    approve.let(0);
    await vi.waitFor(() => expect(text('[data-meet-ready]')).toBe('The invitation for Bo is ready.'));
    expect(verifyState(BO)).toBe('verified');
    expect(verifyState(EVA)).toBe('unverified');
  });
});

describe('an approval whose answer was lost', () => {
  const unknown = { code: 'invite_unknown', message: 'We do not know whether the invite was made. Check again before you make a new one.' };
  const lose = async (job: 'add' | 'accept', settle: () => Promise<unknown>) => {
    const source = await open(job, (s) => {
      s.inviteOwnApprove = vi.fn(async () => { throw unknown; });
      s.inviteOwnSettle = vi.fn(settle) as never;
    });
    if (job === 'add') type('[data-invitee]', addRequest(BO, 'Bo'));
    else {
      await vi.waitFor(() => expect(text('[data-invite-accept-submit]')).toBe('Next'));
      type('[data-invite-token]', inviteText(LINK, ANNA, 'Anna'));
    }
    press(job === 'add' ? '[data-invite-create-submit]' : '[data-invite-accept-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect($('[data-invite-lost]')).not.toBeNull());
    return source;
  };
  const buttons = () => [...mount.querySelectorAll('[data-meet-page] .new-grid button')].map((b) => b.textContent);

  it.each(['add', 'accept'] as const)('stands alone with who it is about, one line and one button (%s)', async (job) => {
    await lose(job, async () => { throw unknown; });
    expect(text('[data-invite-lost-who]')).toBe(job === 'add' ? 'Bo' : 'Anna');
    expect(buttons()).toEqual(['Check with your box']);
    expect(mount.querySelectorAll('[data-meet-page] .new-grid input, [data-meet-page] .new-grid textarea')).toHaveLength(0);
    // Said once.
    expect($('[data-meet-page]')!.textContent!.split('We do not know').length - 1).toBe(1);
    // Leaving and coming back keeps it: a second invitation is not offered before this one is known.
    press('[data-meet-back]');
    await pick(job);
    expect(buttons()).toEqual(['Check with your box']);
    // Still not known after a check: still there, and nobody is confirmed.
    press('[data-invite-check]');
    await new Promise((done) => setTimeout(done, 30));
    expect(buttons()).toEqual(['Check with your box']);
    expect(verifyState(job === 'add' ? BO : ANNA)).toBe('unverified');
  });

  it('the link is found: the finished invitation, for the same person', async () => {
    const source = await lose('add', async () => ({ kind: 'invite_create', invite_id: 'i9', invite_link: LINK, invitee: BO, expires_at_ms: EXPIRY * 1000 }));
    press('[data-invite-check]');
    await vi.waitFor(() => expect(text('[data-meet-ready]')).toBe('The invitation for Bo is ready.'));
    expect($('[data-invite-lost]')).toBeNull();
    expect(text('[data-invite-link] details code')).toBe(LINK);
    expect(text('[data-invite-link] [data-person-code="own"]')).toBe(ownCode);
    expect(verifyState(BO)).toBe('verified');
    expect(source.inviteOwnApprove).toHaveBeenCalledTimes(1);
  });

  it('it was not made: said so, and the form is there again', async () => {
    await lose('add', async () => { throw { code: 'invite_not_done', message: 'No invite was made. Press again to ask your box anew.' }; });
    press('[data-invite-check]');
    await vi.waitFor(() => expect($('[data-invite-create-submit]')).not.toBeNull());
    expect($('[data-invite-lost]')).toBeNull();
    expect($('[data-invite-create]')!.textContent).toContain('No invite was made');
    expect($<HTMLInputElement>('[data-invitee-name]')!.value).toBe('Bo');
    expect(verifyState(BO)).toBe('unverified');
  });

  it('an accept that did go through: the inviter by name, confirmed', async () => {
    await lose('accept', async () => ({ kind: 'invite_accept', inviter_pubkey: ANNA, addr: ADDR }));
    press('[data-invite-check]');
    await vi.waitFor(() => expect(text('[data-redeemed-line]')).toContain('Anna is saved'));
    expect(petnameOf(ANNA)).toBe('Anna');
    expect(verifyState(ANNA)).toBe('verified');
  });

  it('says it in Danish', async () => {
    setLanguagePref('da');
    const source = await open('add', (s) => { s.inviteOwnApprove = async () => { throw unknown; }; });
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(text('[data-invite-lost]')).toContain('Vi ved ikke, om invitationen blev lavet. Tjek, før du laver en ny.'));
    expect(text('[data-invite-check]')).toBe('Tjek med din boks');
    expect(source).toBeTruthy();
  });
});

it('accepting without the code screen keeps the claimed name, and says it is not confirmed', async () => {
  await open('accept', (source) => {
    const overview = source.nodeOverview;
    source.nodeOverview = async () => ({ ...await overview(), capabilities: [OWNER_DEVICE_APPROVAL] });
    source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }) as never;
    source.inviteRedeem = vi.fn(async () => ({ inviter_pubkey: ANNA, addr: ADDR }));
  });
  await vi.waitFor(() => expect(text('[data-invite-accept-submit]')).toBe('Accept invite'));
  type('[data-invite-token]', inviteText(LINK, ANNA, 'Anna'));
  press('[data-invite-accept-submit]');
  await vi.waitFor(() => expect(text('[data-redeemed-line]')).toContain('Anna is saved'));
  expect(petnameOf(ANNA)).toBe('Anna');
  expect(verifyState(ANNA)).toBe('unverified');
  expect(text('[data-redeemed] details')).toContain('Name not confirmed');
  expect(seen($('[data-redeemed]')!)).not.toContain('Name not confirmed');
});

describe('what the one press confirms', () => {
  const compare = async (lang: 'en' | 'da', change?: Parameters<typeof open>[1]) => {
    setLanguagePref(lang);
    const source = await open('add', change);
    type('[data-invitee]', addRequest(BO, 'Bo'));
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
    return source;
  };

  it.each([
    ['en', true, 'The code matches, approve with Touch ID'], ['en', false, 'The code matches, approve'],
    ['da', true, 'Koden passer, godkend med Touch ID'], ['da', false, 'Koden passer, godkend'],
  ] as const)('the button says the code matches, and Touch ID only when it will ask (%s, asks: %s)', async (lang, asks, words) => {
    await compare(lang, (source) => { source.approvalPrompts = async () => asks; });
    await vi.waitFor(() => expect(text('[data-invite-own-approve]')).toBe(words));
    expect(/Touch ID/.test(text('[data-invite-own-confirm]'))).toBe(asks);
  });

  it('is kept with that person, and only after the press went through', async () => {
    const source = await compare('en');
    expect(verifyState(BO)).toBe('unverified');
    const approve = source.inviteOwnApprove;
    source.inviteOwnApprove = async () => { throw { code: 'invite_not_done', message: 'No invite was made.' }; };
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(text('[data-invite-create]')).toContain('No invite was made'));
    expect(verifyState(BO)).toBe('unverified');
    source.inviteOwnApprove = approve;
    press('[data-invite-create-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-approve]')).not.toBeNull());
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect($('[data-meet-ready]')).not.toBeNull());
    expect(verifyState(BO)).toBe('verified');
  });

  it.each([
    ['en', /all three groups/], ['da', /alle tre grupper/],
  ] as const)('all three groups are asked for wherever a code stands, in three equal boxes (%s)', async (lang, words) => {
    await compare(lang);
    expect(text('[data-meet-compare]')).toMatch(words);
    expect($('[data-invite-own-confirm] [data-person-code]')!.children).toHaveLength(3);
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect($('[data-invite-link] [data-person-code]')).not.toBeNull());
    expect(seen($('[data-invite-link]')!)).toMatch(words);
    press('[data-meet-back]');
    await pick('added');
    expect(seen($('[data-new-track]')!)).toMatch(words);
    expect([...$('[data-new-track] [data-person-code]')!.children].map((g) => g.textContent)).toEqual(ownCode.split(' '));
  });
});

describe('the one who accepts', () => {
  const acceptUpTo = async (pasted: string, change?: Parameters<typeof open>[1]) => {
    const source = await open('accept', change);
    type('[data-invite-token]', pasted);
    press('[data-invite-accept-submit]');
    await vi.waitFor(() => expect($('[data-invite-own-confirm="invite_accept"]')).not.toBeNull());
    return source;
  };

  it('pastes the message, compares the inviter’s code, and keeps them by name', async () => {
    const source = await acceptUpTo(inviteText(LINK, ANNA, 'Anna'));
    expect(source.inviteOwnAsk).toHaveBeenCalledWith({ kind: 'accept', invite: LINK });
    expect(text('[data-invite-own-confirm] [data-meet-claim]')).toBe('They call themselves “Anna”. That is not confirmed.');
    expect(text('[data-meet-saved-as]')).toBe('Saved as Anna');
    expect(text('[data-invite-own-confirm] [data-person-code]')).toBe(personCode(ANNA));
    expect(source.inviteOwnApprove).not.toHaveBeenCalled();
    press('[data-invite-own-approve]');
    await vi.waitFor(() => expect(text('[data-redeemed-line]')).toContain('Anna is saved'));
    expect(petnameOf(ANNA)).toBe('Anna');
    expect(verifyState(ANNA)).toBe('verified');
    expect($('[data-meet-write]')).toBeNull();
  });

  it('does not use a name the text ties to another id than the one the box states', async () => {
    await acceptUpTo(`${LINK}\n${addRequestToken(BO, 'Anna')}`);
    expect(text('[data-invite-own-confirm] [data-meet-claim]')).toBe('The invitation has no name in it.');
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
  expect(text('[data-invite-own-approve]')).toBe('Koden passer, godkend med Touch ID');
  const words = seen(mount.querySelector('.stream')!);
  expect(words).not.toMatch(/hextegn|node-id|ringer op/i);
  expect(words).toContain('Bed Bo læse alle tre grupper højt. De skal være de her:');
});
