import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PRESETS } from '../src/control/sample';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_FIRST_CONTACT_SELF } from '../src/control/ownerApproval';
import { copy, setLanguagePref } from '../src/i18n';
import type { BudgetView } from '../src/control/types';

// Node #818: on a box with one owner device, the press of Send approves the
// first message to a new contact on this device. No wait, no Terminal step.

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('en'); });
const A = 'a'.repeat(64);
const element = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s)!;
const type = (text: string) => {
  const input = element<HTMLTextAreaElement>('[data-composer] textarea');
  input.value = text; input.dispatchEvent(new Event('input', { bubbles: true }));
};
const budget: BudgetView = {
  paused: false, waiting_for_owner: false, preset: 'careful',
  autopay: { state: 'open', open_until_ms: Date.now() + 861400000, ceiling_msat: 500000, basis: 'node_grant' },
  ceiling_msat: 500000, spent_msat: 0, unsettled_msat: 0, rows: [],
  presets: SAMPLE_PRESETS, window_ms: 861400000, max_daily_msat: 100000000, node_grant: null,
};
const view = (over: Record<string, unknown> = {}) => ({
  op_id: 'op-fc', node: 'n', client_id: 'this-mac', client_pubkey: 'ef'.repeat(32), epoch: 1, grant_op: 'g-fc',
  request: { kind: 'first_contact', terms: { recipient: A, max_total_msat: 14000, budget_msat: 100000 } },
  nonce: '22'.repeat(16), expires_at: Math.floor(Date.now() / 1000) + 300, approval_message: 'm', status: 'pending',
  owner_action: 'Approve these exact terms on a different enrolled owner device', ...over,
});
const armed = { id: 'g-fc', ready: true, expires_at_ms: Date.now() + 120_000, owner_command: '', approval_window_secs: 120,
  request: { client_id: 'this-mac', grant_op_id: 'g-fc', recipient: A, max_total_msat: 14000, contact_budget_msat: 100000 } };

/** `caps`: the node's capabilities; `marked`: the node says this device is the box's only owner device. */
function setup(caps: string[], marked: boolean) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.budgetStatus = async () => ({ ...budget });
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: caps });
  source.firstContactRequest = vi.fn(async () => { throw new Error('the console request must not be used'); });
  source.approvalRequest = vi.fn(async () => view(marked ? { self_approval: true } : {}) as never);
  source.approvalStatus = vi.fn(async () => view(marked ? { self_approval: true } : {}) as never);
  source.firstContactStatus = vi.fn(async () => ({ ...armed, ready: false }) as never);
  source.firstContactSelfApprove = vi.fn(async () => armed as never);
  source.send = vi.fn(async (recipient: string) => ({ message_id: 'sent-self', recipient, is_room: false, delivered: true, amount_msat: 14000, sent_at_ms: Date.now() })) as never;
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter remote source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  return source;
}
const press = async (text: string) => {
  await vi.waitFor(() => expect(element('[data-door-quote]')?.getAttribute('data-door-quote')).toBe('14000'));
  type(text);
  element<HTMLButtonElement>('[data-send]').click();
};
const SELF = [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_FIRST_CONTACT_SELF];

it('the only owner device: Send approves this first contact itself and the message goes once', async () => {
  const source = setup(SELF, true);
  await press('hello, new contact');
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(source.approvalRequest).toHaveBeenCalledWith({ kind: 'first_contact', terms: { recipient: A, max_total_msat: 14000, budget_msat: 100000 } });
  // Exactly the node's request, for exactly the pressed contact and cap.
  expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1);
  expect(source.firstContactSelfApprove).toHaveBeenCalledWith('op-fc', 'm', A, 14000, 100000);
  expect(vi.mocked(source.send).mock.calls[0][2]).toBe('hello, new contact');
  expect(source.firstContactRequest).not.toHaveBeenCalled();
  // No wait for another device, no Terminal text, no "needs its own approval".
  expect(mount.querySelector('[data-owner-approval-wait]')).toBeNull();
  expect(mount.querySelector('[data-contact-owner-command]')).toBeNull();
  expect(mount.textContent).not.toContain('needs its own approval');
  expect(mount.textContent).not.toContain('Terminal');
  await vi.waitFor(() => expect(mount.querySelector('[data-message="sent-self"]')).not.toBeNull());
  await new Promise((r) => setTimeout(r, 1200));
  expect(source.send).toHaveBeenCalledTimes(1);
});

it('a refused self approval says one plain Danish line, never the node’s words; nothing is sent', async () => {
  setLanguagePref('da');
  const source = setup(SELF, true);
  source.firstContactSelfApprove = vi.fn(async () => { throw { code: 'approval_forbidden', message: 'node said 403 raw words' }; });
  await press('hej');
  await vi.waitFor(() => expect(element('[data-composer-note]')?.textContent).toBe(copy.da.uiFirstContactSelfRefused));
  expect(copy.da.uiFirstContactSelfRefused).toBe('Ikke godkendt; intet sendt. Tryk Send igen.');
  expect(mount.textContent).not.toContain('raw words');
  expect(mount.textContent).not.toContain(copy.da.uiThisFirstContactNeedsItsOwnApprovalPress);
  expect(element<HTMLTextAreaElement>('[data-composer] textarea').value).toBe('hej');
  expect(source.send).not.toHaveBeenCalled();
  expect(mount.querySelector('[data-owner-approval-wait]')).toBeNull();
});

it('a key-change wait says a device just changed; nothing is sent', async () => {
  const source = setup(SELF, true);
  source.firstContactSelfApprove = vi.fn(async () => { throw { code: 'approval_key_cooldown', message: 'x', reason: 'approval_key_cooldown' }; });
  await press('paused');
  await vi.waitFor(() => expect(element('[data-composer-note]')?.textContent).toBe('Not sent: a device was just added or removed. Press Send again later.'));
  expect(source.send).not.toHaveBeenCalled();
});

it('an older node without the capability keeps today’s wait for the other device', async () => {
  // Even if a view said self_approval, the app never signs it without the node's capability.
  const source = setup([OWNER_DEVICE_APPROVAL], true);
  await press('older node');
  await vi.waitFor(() => expect(element('[data-owner-approval-wait="pending"]')).not.toBeNull());
  expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
  expect(source.send).not.toHaveBeenCalled();
});

it('two owner devices (the node does not mark it): the other device approves, as before', async () => {
  const source = setup(SELF, false);
  await press('two devices');
  await vi.waitFor(() => expect(element('[data-owner-approval-wait="pending"]')).not.toBeNull());
  expect(element('[data-owner-approval-wait]').textContent).toContain('Waiting for your approval on your other owner device');
  expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
  expect(source.send).not.toHaveBeenCalled();
});

it('a first FILE to a new contact never self-approves: it keeps the wait for an approval', async () => {
  const source = setup(SELF, true);
  source.fileSend = vi.fn(async () => { throw new Error('no file may be sent'); }) as never;
  await vi.waitFor(() => expect(element('[data-door-quote]')?.getAttribute('data-door-quote')).toBe('14000'));
  element<HTMLButtonElement>('[data-composer-mode="file"]').click();
  const input = element<HTMLInputElement>('[data-composer] input[type="file"]');
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-send]').disabled).toBe(false));
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(source.approvalRequest).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 300));
  expect(source.firstContactSelfApprove).not.toHaveBeenCalled();
  expect(source.fileSend).not.toHaveBeenCalled();
});

/** A self approval held open (the Touch ID prompt) until `release` is called with its answer. */
function heldSelf(source: ReturnType<typeof setup>) {
  let release!: (answer: () => unknown) => void;
  const answered = new Promise<() => unknown>((r) => { release = r; });
  source.firstContactSelfApprove = vi.fn(async () => (await answered)() as never);
  source.firstContactSelfWithdraw = vi.fn(async () => undefined);
  return (answer: () => unknown) => release(answer);
}

it('editing the draft during the prompt withdraws the press: the host is told, nothing is sent', async () => {
  const source = setup(SELF, true);
  const release = heldSelf(source);
  await press('first words');
  await vi.waitFor(() => expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1));
  type('first words, edited');
  await vi.waitFor(() => expect(source.firstContactSelfWithdraw).toHaveBeenCalled());
  // The host saw the withdrawal before its post: nothing was signed off or armed.
  release(() => { throw { code: 'approval_withdrawn', message: 'withdrawn' }; });
  await new Promise((r) => setTimeout(r, 300));
  expect(source.send).not.toHaveBeenCalled();
  expect(element<HTMLTextAreaElement>('[data-composer] textarea').value).toBe('first words, edited');
  expect(mount.textContent).not.toContain(copy.en.uiFirstContactSelfRefused);
});

it('armed after the draft changed: the next Send to the same contact and limits uses it, no second approval', async () => {
  const source = setup(SELF, true);
  const release = heldSelf(source);
  await press('first words');
  await vi.waitFor(() => expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1));
  type('second words');
  // The post was already out when the edit came: the node's one-use grant is armed.
  release(() => armed);
  await new Promise((r) => setTimeout(r, 300));
  expect(source.send).not.toHaveBeenCalled();
  element<HTMLButtonElement>('[data-send]').click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(vi.mocked(source.send).mock.calls[0][2]).toBe('second words');
  expect(source.approvalRequest).toHaveBeenCalledTimes(1);
  expect(source.firstContactSelfApprove).toHaveBeenCalledTimes(1);
  await new Promise((r) => setTimeout(r, 600));
  expect(source.send).toHaveBeenCalledTimes(1);
});
