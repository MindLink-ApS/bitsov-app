import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PRESETS } from '../src/control/sample';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_FIRST_CONTACT_SELF, OWNER_DEVICE_LOCAL_SELF } from '../src/control/ownerApproval';
import type { BudgetView } from '../src/control/types';
import { readAddRequest } from '../src/control/addRequest';
import { setPetname } from '../src/control/petnames';
import { setLanguagePref } from '../src/i18n';

// A Mac that runs its own box (paired over the local API, not remote), on a box
// that takes its only owner device's approval locally (node #820): one press of
// Send asks for the first contact, signs it, and sends, on the plain path too
// (no daily budget open, a live spending window).

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); });
const A = 'a'.repeat(64);
const element = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s)!;
const type = (text: string) => {
  const input = element<HTMLTextAreaElement>('[data-composer] textarea');
  input.value = text; input.dispatchEvent(new Event('input', { bubbles: true }));
};
const WINDOW = 600_000;
const budget = (): BudgetView => ({
  paused: false, waiting_for_owner: false, preset: 'careful',
  autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
  ceiling_msat: 500000, spent_msat: 0, unsettled_msat: 0, rows: [],
  presets: SAMPLE_PRESETS, window_ms: WINDOW, max_daily_msat: 100000000,
  node_grant: { expires_at_ms: Date.now() + WINDOW, budget_msat: 2_500_000, remaining_msat: 2_500_000, per_call_max_msat: 700_000,
    message_per_payment_max_msat: 6_000, call_per_payment_max_msat: 700_000 },
});
const view = (over: Record<string, unknown> = {}) => ({
  op_id: 'op-fc', node: 'n', client_id: 'this-mac', client_pubkey: 'ef'.repeat(32), epoch: 1, grant_op: 'g-fc',
  request: { kind: 'first_contact', terms: { recipient: A, max_total_msat: 14000 } },
  nonce: '22'.repeat(16), expires_at: Math.floor(Date.now() / 1000) + 300, approval_message: 'm', status: 'pending',
  owner_action: 'Approve these exact terms on a different enrolled owner device', self_approval: true, ...over,
});
const armed = { id: 'g-fc', ready: true, expires_at_ms: Date.now() + 120_000, owner_command: '', approval_window_secs: 120,
  request: { client_id: 'this-mac', grant_op_id: 'g-fc', recipient: A, max_total_msat: 14000, contact_budget_msat: 14000 } };
const LOCAL = [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_FIRST_CONTACT_SELF, OWNER_DEVICE_LOCAL_SELF];

function setup(caps: string[], newContact = true, localOwner = true, remote?: boolean, budgetView: () => BudgetView = budget, before?: (source: ReturnType<typeof sampleSource>) => void) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.budgetStatus = async () => budgetView();
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + WINDOW, pending: null, window_ms: WINDOW });
  // Someone new: nothing was ever sent to them from here.
  const messages = source.messages.bind(source);
  if (newContact) source.messages = async (peer, before) => (await messages(peer, before)).filter((m) => m.sender.toLowerCase() !== SAMPLE_OWN_ID.toLowerCase());
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: caps });
  source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: localOwner,
    device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
  source.firstContactRequest = vi.fn(async () => { throw new Error('the console request must not be used'); });
  source.approvalRequest = vi.fn(async () => view() as never);
  source.approvalStatus = vi.fn(async () => view() as never);
  source.firstContactStatus = vi.fn(async () => ({ ...armed, ready: false }) as never);
  source.firstContactSelfApprove = vi.fn(async () => armed as never);
  source.relationApprove = vi.fn(async () => { throw new Error('no contact envelope is asked for'); }) as never;
  source.send = vi.fn(async (recipient: string) => ({ message_id: 'sent-own', recipient, is_room: false, delivered: true, amount_msat: 14000, sent_at_ms: Date.now() })) as never;
  before?.(source);
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} remote={remote} />, mount);
  return source;
}
const press = async (text: string) => {
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type(text);
  await vi.waitFor(() => expect(element('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('14000'));
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
};

it('own box, plain Send: one press asks the box for the first contact, signs it and sends once', async () => {
  const source = setup(LOCAL);
  await press('hello from my own box');
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(source.approvalRequest).toHaveBeenCalledTimes(1);
  expect(source.approvalRequest).toHaveBeenCalledWith({ kind: 'first_contact', terms: { recipient: A, max_total_msat: 14000 } });
  expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1);
  expect(source.firstContactSelfApprove).toHaveBeenCalledWith('op-fc', 'm', A, 14000, undefined);
  const call = vi.mocked(source.send).mock.calls[0];
  expect(call[2]).toBe('hello from my own box');
  // Sent under the approval the box armed: its first-contact total and contact budget.
  expect(call[3]).toBe(14000);
  expect(call[5]).toBe(14000);
  expect(source.relationApprove).not.toHaveBeenCalled();
  expect(source.firstContactRequest).not.toHaveBeenCalled();
  await new Promise((r) => setTimeout(r, 800));
  expect(source.send).toHaveBeenCalledTimes(1);
});

it('own box on a node without the local capability (rc25): nothing is signed here, the plain send goes as today', async () => {
  const source = setup([OWNER_DEVICE_APPROVAL, OWNER_DEVICE_FIRST_CONTACT_SELF]);
  await press('older box');
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
  expect(source.approvalRequest).not.toHaveBeenCalled();
  expect(vi.mocked(source.send).mock.calls[0][5]).toBeUndefined();
});

it('own box started without this Mac as its owner device (node #820 flag off): nothing is signed here; the box words are shown', async () => {
  const source = setup(LOCAL, true, false);
  const words = 'Your box must approve this contact first, and it was started without this Mac as its owner device. Start your box again from this Mac, then send. Nothing was sent.';
  source.send = vi.fn(async () => { throw { code: 'box_needs_update', message: words }; }) as never;
  await press('box started plainly');
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
  expect(source.approvalRequest).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(mount.textContent).toContain('Start your box again from this Mac'));
  await new Promise((r) => setTimeout(r, 300));
  expect(source.send).toHaveBeenCalledTimes(1);
});

it('a refused self approval on the plain path sends nothing and keeps the words', async () => {
  const source = setup(LOCAL);
  source.firstContactSelfApprove = vi.fn(async () => { throw { code: 'approval_forbidden', message: 'raw' }; });
  await press('keep me');
  await vi.waitFor(() => expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 300));
  expect(source.send).not.toHaveBeenCalled();
  expect(element<HTMLTextAreaElement>('[data-composer] textarea').value).toBe('keep me');
  expect(mount.textContent).not.toContain('raw');
});

it('a reply the box refuses as a first contact (price_open: their entry fee) is approved the same way on the next press', async () => {
  const source = setup(LOCAL, false);
  let refused = false;
  source.send = vi.fn(async (recipient: string) => {
    if (!refused) { refused = true; throw { code: 'grant_readmission', message: 'host words' }; }
    return { message_id: 'sent-own', recipient, is_room: false, delivered: true, amount_msat: 14000, sent_at_ms: Date.now() };
  }) as never;
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type('thanks for writing');
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  // A reply: nothing was asked before the box said what it costs.
  expect(source.approvalRequest).not.toHaveBeenCalled();
  // The words come back, the cost is the door's, and it is said as a first-time cost.
  await vi.waitFor(() => expect(element<HTMLTextAreaElement>('[data-composer] textarea').value).toBe('thanks for writing'));
  // Back once: in the field, never also as an unsent card that a second press could send again.
  await new Promise((r) => setTimeout(r, 50));
  expect(mount.querySelector('[data-unsent]')).toBeNull();
  await vi.waitFor(() => expect(element('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('14000'));
  await vi.waitFor(() => expect(mount.textContent).toContain('the first time'));
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(source.approvalRequest).toHaveBeenCalledWith({ kind: 'first_contact', terms: { recipient: A, max_total_msat: 14000 } });
  expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1);
  expect(vi.mocked(source.send).mock.calls[1][5]).toBe(14000);
});

it('an answer the box would refuse whatever is approved (a session exists, their door is over the message limit): a plain line, no approval', async () => {
  const source = setup(LOCAL, false);
  source.send = vi.fn(async () => {
    throw { code: 'reply_not_admitted', message: 'This person has not opened for your answer yet. Ask them to send you an invitation. Nothing was sent.' };
  }) as never;
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type('thanks for writing');
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(element('[data-reply-not-admitted]')).not.toBeNull());
  expect(element('[data-reply-not-admitted]').textContent).toContain('has not opened for your answer yet. Ask them to send you an invitation. Nothing was sent.');
  // The words stay, and nothing offers an approval or a first-time cost.
  await vi.waitFor(() => expect(element<HTMLTextAreaElement>('[data-composer] textarea').value).toBe('thanks for writing'));
  expect(element('[data-reply-first]')).toBeNull();
  // Back once: in the field, never also as an unsent card that a second press could send again.
  await new Promise((r) => setTimeout(r, 50));
  expect(mount.querySelector('[data-unsent]')).toBeNull();
  // Said with their name once, under the composer.
  expect(mount.textContent!.split('Robin has not opened').length - 1).toBe(1);
  // One action: a ready line to send them, with this box's id.
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { copied.push(t); } } });
  element<HTMLButtonElement>('[data-reply-ask-invite]').click();
  await vi.waitFor(() => expect(copied.length).toBe(1));
  // The other person pastes it whole: it reads as this person's request to be added.
  expect(readAddRequest(copied[0], A)).toMatchObject({ ok: true, id: SAMPLE_OWN_ID.toLowerCase() });
  // Another press asks nothing either: it is refused the same way, unpaid.
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(source.approvalRequest).not.toHaveBeenCalled();
  expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
});

it('before the press, the most the first message can cost stands by the field; one press then approves and sends under it', async () => {
  const source = setup(LOCAL);
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type('first words');
  await vi.waitFor(() => expect(element('[data-first-message-max]')).not.toBeNull());
  const line = element('[data-first-message-max]');
  expect(line.getAttribute('data-first-message-max')).toBe('14000');
  expect(line.textContent).toBe('First message: at most 14 sats');
  expect(line.closest('.sr-only')).toBeNull();
  expect(source.send).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(vi.mocked(source.send).mock.calls[0][3]).toBe(14000);
});

it('writing first to someone not invited: before the press it says they can answer only after an invitation, with the way to make one', async () => {
  setup(LOCAL);
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type('first words');
  await vi.waitFor(() => expect(element('[data-card-answer-needs-invite]')).not.toBeNull());
  expect(element('[data-card-answer-needs-invite]').textContent).toContain('can answer only once you have sent them an invitation.');
  element<HTMLButtonElement>('[data-card-make-invite]').click();
  // New opens with them filled in as the invitee; nothing is made until its own presses.
  await vi.waitFor(() => expect(mount.querySelector('[data-invite-create]')).not.toBeNull());
  // This box takes no signed invites: the older way, whole, with the reader at their name.
  expect(mount.querySelector('[data-meet-page]')!.getAttribute('data-meet-page')).toBe('old');
  expect(element<HTMLInputElement>('[data-invitee-name]').value).toBe('Robin');
  expect(mount.querySelector('[data-invitee]')).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(element('[data-invitee-name]')));
  expect(mount.querySelector('[data-invite-redeem]')).not.toBeNull();
});

it('someone known only by the name they give themselves: it is filled in and shown as claimed', async () => {
  setPetname(A, '');
  setup(LOCAL);
  setPetname(A, '');
  await vi.waitFor(() => expect(mount.querySelector(`[data-track="peer:${A}"]`)).not.toBeNull());
  element<HTMLButtonElement>(`[data-track="peer:${A}"]`).click();
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type('first words');
  await vi.waitFor(() => expect(mount.querySelector('[data-card-make-invite]')).not.toBeNull());
  element<HTMLButtonElement>('[data-card-make-invite]').click();
  await vi.waitFor(() => expect(mount.querySelector('[data-meet-claim]')).not.toBeNull());
  const claimed = element<HTMLInputElement>('[data-invitee-name]').value;
  expect(claimed).not.toBe('');
  expect(element('[data-meet-claim]').textContent).toBe(`They call themselves “${claimed}”. That is not confirmed.`);
});

// Every combination ends in a working approval or in plain words: never a branch the box refuses.
// Offered only with both node capabilities and, on a Mac's own box (remote={false}), the local one
// and this start's owner device; over a remote pairing the tunnel takes it.
const PLAIN = 'Approve this contact at your box first. Nothing was sent.';
const TABLE = [false, true].flatMap((remote) => [false, true].flatMap((fc) => [false, true].flatMap((local) => [false, true].map((flag) => ({ remote, fc, local, flag })))));
it.each(TABLE)('remote=$remote first-contact=$fc local=$local owner-device=$flag: an approval that works, or plain words', async ({ remote, fc, local, flag }) => {
  const caps = [OWNER_DEVICE_APPROVAL, ...(fc ? [OWNER_DEVICE_FIRST_CONTACT_SELF] : []), ...(local ? [OWNER_DEVICE_LOCAL_SELF] : [])];
  const source = setup(caps, true, flag, remote);
  const send = source.send;
  // The host refuses a first contact sent without an approval in plain words.
  source.send = vi.fn(async (...args: Parameters<typeof send>) => {
    if (args[5] === undefined) throw { code: 'owner_only', message: PLAIN };
    return send(...args);
  }) as never;
  await press('table words');
  const offered = fc && (remote || (local && flag));
  if (offered) {
    await vi.waitFor(() => expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(vi.mocked(source.send).mock.calls.some((c) => c[5] === 14000)).toBe(true));
  } else {
    await vi.waitFor(() => expect(mount.textContent).toContain(PLAIN));
    expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
    expect(source.approvalRequest).not.toHaveBeenCalled();
  }
  dispose?.(); mount.remove();
});

it('with an empty field neither the most it can cost nor the invitation line is said; they come with the words', async () => {
  setup(LOCAL);
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  await new Promise((r) => setTimeout(r, 300));
  expect(mount.querySelector('[data-press-max]')).toBeNull();
  expect(mount.querySelector('[data-card-answer-needs-invite]')).toBeNull();
  type('words');
  await vi.waitFor(() => expect(mount.querySelector('[data-first-message-max]')).not.toBeNull());
  expect(mount.querySelector('[data-card-answer-needs-invite]')).not.toBeNull();
  type('');
  await vi.waitFor(() => expect(mount.querySelector('[data-press-max]')).toBeNull());
});

// A file, a Retry delivery or a call to someone the box has not let in makes no Send press of its
// own, and the host refuses it "at your node". On this Mac's own box that is this person, here:
// the step that works is a first message (one Touch ID), then files and calls go.
const HOST_REFUSAL = 'Approve this contact at your node first. Nothing was sent.';
const OWN_MAC_STEP = {
  en: 'Your box has not let this contact in yet. Send them a message first: it asks for your Touch ID once, and then files and calls to them work. Nothing was sent.',
  da: 'Din boks har ikke lukket denne kontakt ind endnu. Send en besked til dem først: den beder om dit Touch ID én gang, og derefter virker filer og opkald til dem. Intet blev sendt.',
};
// The host's sentence as the app shows it in Danish (hostCopy): never left on this Mac either.
const HOST_REFUSAL_DA = 'Godkend først denne kontakt på din boks. Intet blev sendt.';

it.each(([
  ['own box that lets a contact in with Touch ID', LOCAL, undefined, true],
  ['a box at home', LOCAL, true, false],
  ['own box without the local capability', [OWNER_DEVICE_APPROVAL], undefined, false],
] as const).flatMap((row) => (['en', 'da'] as const).map((lang) => [...row, lang] as const)))('a refusal "at your node" for a contact not let in: %s (%s, %s, %s, %s)', async (_, caps, remote, ownWords, lang) => {
  setLanguagePref(lang);
  const source = setup([...caps], true, true, remote);
  source.send = vi.fn(async () => { throw { code: 'owner_only', message: HOST_REFUSAL }; }) as never;
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type('hello');
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  if (ownWords) {
    await vi.waitFor(() => expect(source.send).toHaveBeenCalled());
    await vi.waitFor(() => expect(mount.textContent).toContain(OWN_MAC_STEP[lang]));
    expect(mount.textContent).not.toContain(HOST_REFUSAL);
    expect(mount.textContent).not.toContain(HOST_REFUSAL_DA);
  } else {
    await new Promise((r) => setTimeout(r, 1500));
    expect(mount.textContent).not.toContain(OWN_MAC_STEP[lang]);
  }
  setLanguagePref('en');
});

// Through the composer, as a real own-Mac box reports itself (the local capability, this Mac its
// only owner device, registered): a file, a Retry and a call to someone the box has not let in.
// None waits for "your other device" (there is none) or for a command at the node: each says the
// one step that works, in Danish too, and asks the box for nothing it cannot approve here.
const OTHER_DEVICE = /Venter på din anden enhed|Venter på din godkendelse på din anden ejerenhed|Waiting for your other device|on your other owner device|konsensus|Terminal/;
const autopayOpen = (): BudgetView => ({ ...budget(), node_grant: null,
  autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500000, basis: 'node_grant' }, window_ms: 86_400_000 });

it.each(['da', 'en'] as const)('own box, a FILE to a contact not let in: the step that works, no wait for another device, nothing asked (%s)', async (lang) => {
  setLanguagePref(lang);
  const source = setup(LOCAL, true, true, undefined, autopayOpen);
  source.fileSend = vi.fn(async () => { throw new Error('no file may be sent'); }) as never;
  await vi.waitFor(() => expect(mount.querySelector('[data-composer-mode="file"]')).not.toBeNull());
  element<HTMLButtonElement>('[data-composer-mode="file"]').click();
  const input = element<HTMLInputElement>('[data-composer] input[type="file"]');
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(mount.textContent).toContain(OWN_MAC_STEP[lang]));
  await new Promise((r) => setTimeout(r, 300));
  expect(mount.querySelector('[data-owner-approval-wait]')).toBeNull();
  expect(mount.textContent).not.toMatch(OTHER_DEVICE);
  expect(source.approvalRequest).not.toHaveBeenCalled();
  expect(source.firstContactRequest).not.toHaveBeenCalled();
  expect(source.fileSend).not.toHaveBeenCalled();
  setLanguagePref('en');
});

it('a box with a second owner device keeps the wait for it on a file: that device exists', async () => {
  const source = setup(LOCAL, true, true, undefined, autopayOpen);
  source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 2, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true,
    device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }, { key_id: 'k2', fingerprint: 'CD', name: null, registered_at: 2 }] }) as never;
  source.approvalRequest = vi.fn(async () => view({ self_approval: false }) as never);
  source.approvalStatus = vi.fn(async () => view({ self_approval: false }) as never);
  await vi.waitFor(() => expect(mount.querySelector('[data-composer-mode="file"]')).not.toBeNull());
  element<HTMLButtonElement>('[data-composer-mode="file"]').click();
  const input = element<HTMLInputElement>('[data-composer] input[type="file"]');
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(element('[data-owner-approval-wait="pending"]')).not.toBeNull());
  expect(mount.textContent).not.toContain(OWN_MAC_STEP.en);
});

const UNDELIVERED = { code: 'payment_settled_undelivered', message: 'Payment settled (14000 msat paid), message not yet delivered.', undelivered: { paid_msat: 14000, retry: true }, pending_id: 'rec-1' };
const sendUndelivered = async (source: ReturnType<typeof setup>) => {
  source.send = vi.fn(async () => { throw UNDELIVERED; }) as never;
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  type('hej Robin');
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(mount.querySelector('[data-artifact="undelivered"]')).not.toBeNull());
};

it('own box, Retry delivery the box refuses "at your node": the step that works, in Danish', async () => {
  setLanguagePref('da');
  const source = setup(LOCAL);
  await sendUndelivered(source);
  source.retry = vi.fn(async () => { throw { code: 'owner_only', message: HOST_REFUSAL }; }) as never;
  element<HTMLButtonElement>('[data-retry-delivery]').click();
  await vi.waitFor(() => expect(source.retry).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(mount.textContent).toContain(OWN_MAC_STEP.da));
  expect(mount.textContent).not.toContain(HOST_REFUSAL_DA);
  expect(mount.textContent).not.toContain(HOST_REFUSAL);
  expect(mount.textContent).not.toMatch(OTHER_DEVICE);
  setLanguagePref('en');
});

it('own box, a Retry that needs admission again: no request for "the owner at the node"; the step that works, in Danish', async () => {
  setLanguagePref('da');
  const source = setup(LOCAL);
  await sendUndelivered(source);
  source.retry = vi.fn(async () => { throw { code: 'retry_needs_admission', message: 'Deliver again paid nothing new. Delivering the message needs a new payment. Nothing was paid.',
    admission: { admission_msat: 0, message_msat: 2000, max_routing_fee_msat: 5000, total_msat: 7000, quoted: true } }; }) as never;
  element<HTMLButtonElement>('[data-retry-delivery]').click();
  await vi.waitFor(() => expect(mount.querySelector('[data-retry-approve]')).not.toBeNull());
  element<HTMLButtonElement>('[data-retry-approve]').click();
  await vi.waitFor(() => expect(element('[data-retry-note]')?.textContent).toBe(OWN_MAC_STEP.da));
  expect(source.firstContactRequest).not.toHaveBeenCalled();
  expect(mount.querySelector('[data-retry-owner]')).toBeNull();
  expect(source.retry).toHaveBeenCalledTimes(1);
  expect(mount.textContent).not.toMatch(OTHER_DEVICE);
  setLanguagePref('en');
});

it('own box, a CALL the box refuses "at your node": the step that works, in Danish', async () => {
  setLanguagePref('da');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  // A microphone and a peer connection that do nothing: the box's answer to the offer is what is tested.
  localStorage.setItem('bitsov.mic.offered', '1');
  const track = { kind: 'audio', enabled: true, readyState: 'live', stop() {}, addEventListener() {}, removeEventListener() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [], addTrack() {}, removeTrack() {} };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream } });
  vi.stubGlobal('RTCPeerConnection', class {
    iceGatheringState = 'complete'; iceConnectionState = 'new'; connectionState = 'new'; localDescription: unknown = null;
    onconnectionstatechange = null;
    addTrack() { return { replaceTrack: async () => {} }; }
    async createOffer() { return { type: 'offer', sdp: 'x' }; } async createAnswer() { return { type: 'answer', sdp: 'x' }; }
    async setLocalDescription(d: unknown) { this.localDescription = d; } async setRemoteDescription() {} async addIceCandidate() {} async getStats() { return new Map(); }
    addEventListener() {} removeEventListener() {} restartIce() {} close() {}
  });
  const source = setup(LOCAL, true, true, undefined, () => ({ ...budget(), autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 5_000_000, basis: 'node_grant' } }));
  // Paired with spending, as this Mac's own app is: the call goes as far as the box's answer.
  const pairing = source.pairingStatus.bind(source);
  source.pairingStatus = async () => ({ ...await pairing(), state: 'paired', scopes: ['read', 'receive', 'spend'] }) as never;
  source.callSignal = vi.fn(async () => { throw { code: 'owner_only', message: HOST_REFUSAL }; }) as never;
  await vi.waitFor(() => expect(mount.querySelector('[data-call-buttons] [data-call="audio"]')).not.toBeNull());
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-call-buttons] [data-call="audio"]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-call-buttons] [data-call="audio"]').click();
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
  element<HTMLButtonElement>('[data-call-confirm="audio"]').click();
  await vi.waitFor(() => expect(source.callSignal).toHaveBeenCalled());
  await vi.waitFor(() => expect(mount.textContent).toContain(OWN_MAC_STEP.da));
  expect(mount.textContent).not.toContain(HOST_REFUSAL_DA);
  expect(mount.textContent).not.toContain(HOST_REFUSAL);
  expect(mount.textContent).not.toMatch(OTHER_DEVICE);
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  localStorage.removeItem('bitsov.mic.offered');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLanguagePref('en');
});

it.each([true, false])('own box, a contact the box already holds a session with (never written to: %s): the plain price, one press, no approval', async (neverWritten) => {
  const source = setup(LOCAL, neverWritten, true, undefined, budget, (s) => {
    const peers = s.peers.bind(s);
    s.peers = async () => (await peers()).map((p) => (p.node_id.toLowerCase() === A ? { ...p, session: true } : p));
    s.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: 1000, peer_age_secs: 30, max_routing_fee_msat: 5000, peer_stale: false });
    s.firstContactQuote = vi.fn(async () => { throw new Error('no door is priced for them'); });
  });
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  await vi.waitFor(() => expect(element('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
  type('we know each other');
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(vi.mocked(source.send).mock.calls[0][3]).toBe(6000);
  expect(source.approvalRequest).not.toHaveBeenCalled();
  expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
  expect(source.firstContactQuote).not.toHaveBeenCalled();
});
