import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';
import type { NodeGrantSummary } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

// A phone paired to a box (not the owner), with no `spend` on its token, no
// node grant and no contact envelope, is refused by the box on every send,
// a free one too (node test `fresh_paired_phone_cannot_send_even_a_free_message`),
// and cannot approve spending itself over remote access. So Send waits, with
// the reason in place, instead of failing after the press.

const EN = 'Approve spending on the computer next to your box to send from this phone.';
const DA = 'Godkend forbrug på computeren ved siden af din boks for at sende fra denne telefon.';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); setLanguagePref('en'); });

type Shape = { phone?: boolean; remote?: boolean; localApproval?: boolean; spendScoped?: () => boolean; active?: () => boolean; ownId?: () => string };
async function mount(source: Source, shape: Shape = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const scoped = shape.spendScoped ?? (() => false);
  dispose = render(() => (
    <ControlCenter source={source} active={shape.active?.() ?? true} ready error={null} ownId={shape.ownId?.() ?? SAMPLE_OWN_ID} firstRun={null}
      phone={shape.phone ?? true} remote={shape.remote ?? true} localApproval={shape.localApproval ?? false} spendScoped={scoped()} />
  ), document.body);
  await vi.waitFor(() => expect(document.querySelector('[data-track^="peer:"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-track^="peer:"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('[data-composer]')).not.toBeNull());
}
const noGrant = (source: Source) => {
  const budget = source.budgetStatus;
  source.budgetStatus = async () => ({ ...await budget(), node_grant: null });
};
const withGrant = (source: Source, grant: Partial<NodeGrantSummary> = {}) => {
  const budget = source.budgetStatus;
  // One grant: the same expiry on every read, as the box reports it.
  const expires = Date.now() + 3_600_000;
  source.budgetStatus = async () => ({ ...await budget(), node_grant: {
    expires_at_ms: expires, budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 10_000,
    message_per_payment_max_msat: 10_000, ...grant } });
};
const type = (text: string) => {
  const box = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
  box.value = text; box.dispatchEvent(new Event('input', { bubbles: true }));
};
const send = () => document.querySelector<HTMLButtonElement>('[data-composer] [data-send]')!;
const reason = () => document.querySelector('[data-composer] [data-send-disabled-reason]')?.textContent ?? null;
const submit = () => document.querySelector<HTMLFormElement>('[data-composer] form, form[data-composer]')!.requestSubmit();
const waitGrey = async (words = EN) => {
  await vi.waitFor(() => { expect(send().disabled).toBe(true); expect(reason()).toBe(words); });
};

it('a paid message waits on a phone that cannot spend, and the press sends nothing', async () => {
  const source = sampleSource(); noGrant(source);
  const sent = vi.spyOn(source, 'send');
  await mount(source);
  type('hello');
  await waitGrey();
  submit();
  await new Promise(r => setTimeout(r, 50));
  expect(sent).not.toHaveBeenCalled();
  expect(document.querySelector('[data-first-spend-scrim]')).toBeNull();
});

it('a free message waits too: the box refuses even a free send without spend', async () => {
  const source = sampleSource(); noGrant(source);
  const quote = source.priceQuote;
  source.priceQuote = async (peer) => ({ ...await quote(peer), peer_msat: 0 });
  const sent = vi.spyOn(source, 'send');
  await mount(source);
  type('free hello');
  await waitGrey();
  submit();
  await new Promise(r => setTimeout(r, 50));
  expect(sent).not.toHaveBeenCalled();
  expect(document.querySelector('[data-first-spend-scrim]')).toBeNull();
});

it('a file waits, with the same words', async () => {
  const source = sampleSource(); noGrant(source);
  const fileSend = vi.spyOn(source, 'fileSend');
  await mount(source);
  document.querySelector<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
  const input = document.querySelector<HTMLInputElement>('[data-file-input]')!;
  Object.defineProperty(input, 'files', { value: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await waitGrey();
  submit();
  await new Promise(r => setTimeout(r, 50));
  expect(fileSend).not.toHaveBeenCalled();
});

it('pay waits, with the same words', async () => {
  const source = sampleSource(); noGrant(source);
  await mount(source);
  document.querySelector<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
  await waitGrey();
});

it('in Danish', async () => {
  setLanguagePref('da');
  const source = sampleSource(); noGrant(source);
  await mount(source);
  type('hej');
  await waitGrey(DA);
});

it('the owner, with empty scopes and no grant, is not held by this rule', async () => {
  const source = sampleSource(); noGrant(source);
  await mount(source, { phone: false, remote: false, localApproval: true });
  type('hello');
  await new Promise(r => setTimeout(r, 50));
  expect(reason()).not.toBe(EN);
});

it('a phone pairing on its own box (not remote) is not held by this rule', async () => {
  const source = sampleSource(); noGrant(source);
  await mount(source, { remote: false });
  type('hello');
  await new Promise(r => setTimeout(r, 50));
  expect(reason()).not.toBe(EN);
});

it('a phone with a node grant, or a contact envelope, may send', async () => {
  for (const grant of [{}, { envelopes: { placeholder: Date.now() + 3_600_000 } }]) {
    const source = sampleSource(); withGrant(source, grant);
    await mount(source);
    type('hello');
    await new Promise(r => setTimeout(r, 50));
    expect(reason()).not.toBe(EN);
    dispose?.(); document.body.innerHTML = '';
  }
});

it('a phone whose token has spend may send, and a token refresh lifts the wait', async () => {
  const source = sampleSource(); noGrant(source);
  const [scoped, setScoped] = createSignal(false);
  await mount(source, { spendScoped: scoped });
  type('hello');
  await waitGrey();
  setScoped(true);
  await vi.waitFor(() => expect(reason()).not.toBe(EN));
});

it('a refused press holds Send with the words until the token or grant changes', async () => {
  const source = sampleSource(); withGrant(source);
  const refuse = async () => { throw { code: 'spend_refused', message: 'refused' }; };
  source.send = vi.fn(refuse);
  source.budgetApprove = vi.fn(refuse) as never;
  const [scoped, setScoped] = createSignal(true);
  await mount(source, { spendScoped: scoped });
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  // The first paid send asks for the budget first; allow it, and the box refuses.
  await vi.waitFor(() => expect(document.querySelector('[data-first-spend-allow]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-first-spend-allow]')!.click();
  await vi.waitFor(() => expect(vi.mocked(source.send).mock.calls.length + vi.mocked(source.budgetApprove).mock.calls.length).toBeGreaterThan(0));
  await waitGrey();
  await new Promise(r => setTimeout(r, 50));
  expect(reason()).toBe(EN);
  // A new token ends the hold; the grant still lets the next press ask the box.
  setScoped(false);
  await vi.waitFor(() => expect(reason()).not.toBe(EN));
  // Back to a token with spend: a new token, so the old refusal no longer holds.
  setScoped(true);
  await new Promise(r => setTimeout(r, 50));
  expect(reason()).not.toBe(EN);
});

// spend_locked is the host's own approval state (approval changed mid-send, the
// window closed), not the box refusing this phone. Approving again must let the
// next press go: holding it on [spendScoped, node_grant] would keep the phone on
// "approve spending" until a restart, since approving changes neither.
it('a local spend_locked does not hold Send: approve, and the next press goes', async () => {
  const source = sampleSource(); withGrant(source);
  // The first approval meets a closed or changed local window; the next one goes through.
  let approvals = 0;
  const realApprove = source.budgetApprove.bind(source);
  source.budgetApprove = vi.fn(async (...args: unknown[]) => {
    approvals += 1;
    if (approvals === 1) throw { code: 'spend_locked', message: 'Approve spending first' };
    return (realApprove as (...a: unknown[]) => unknown)(...args);
  }) as never;
  await mount(source, { spendScoped: () => true });
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(document.querySelector('[data-first-spend-allow]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-first-spend-allow]')!.click();
  await vi.waitFor(() => expect(approvals).toBe(1));
  await new Promise(r => setTimeout(r, 50));
  // Not held with the phone words: the refusal was this app's approval, not the box.
  expect(reason()).not.toBe(EN);
  // Approve again: the next press reaches the box.
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(document.querySelector('[data-first-spend-allow]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-first-spend-allow]')!.click();
  await vi.waitFor(() => expect(approvals).toBe(2));
  // The press reached the box again (the sample box then waits for its owner).
  expect(reason()).not.toBe(EN);
});

it('a computer paired over remote access is not held by this rule (the words name a phone)', async () => {
  const source = sampleSource(); noGrant(source);
  await mount(source, { phone: false });
  type('hello');
  await new Promise(r => setTimeout(r, 50));
  expect(reason()).not.toBe(EN);
});

it('a phone that is the owner (local approval) is not held by this rule', async () => {
  const source = sampleSource(); noGrant(source);
  await mount(source, { localApproval: true });
  type('hello');
  await new Promise(r => setTimeout(r, 50));
  expect(reason()).not.toBe(EN);
});

// A phone with its own registered biometric key approves a contact itself
// (approveContact over remote access). With no spend scope and no grant yet,
// that approval is the very thing that gives it a grant, so the gate stands
// aside exactly when the press would be that approval, and only then.
const registered = (source: Source) => {
  source.deviceKeyStatus = async () => ({ available: true, state: 'registered', fingerprint: '3F9A-12C4-77B0-E51D', owner_action: null, expires_at_ms: null });
};
/** The box grants on approval, as a real box answers: an open window on the
 * node grant with this contact's envelope, and budget reads that carry it. */
const grantOnApprove = (source: Source) => {
  let peer: string | null = null;
  const until = Date.now() + 3_600_000;
  const budget = source.budgetStatus;
  source.budgetStatus = async () => {
    const view = await budget();
    if (peer === null) return view;
    return { ...view, node_grant: { expires_at_ms: until, budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 10_000,
      message_per_payment_max_msat: 10_000, envelopes: { [peer]: until }, envelope_id_by_recipient: { [peer]: 'env-1' } } };
  };
  source.relationApprove = vi.fn(async (to: string) => {
    peer = to.toLowerCase();
    return { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000,
      granted_op: 'cd34', envelope_id: 'env-1' };
  }) as never;
};

it('a registered phone with no scope and no grant may approve: the press asks for its own approval and sends nothing', async () => {
  const source = sampleSource(); noGrant(source); registered(source);
  const approve = vi.spyOn(source, 'relationApprove');
  const sent = vi.spyOn(source, 'send');
  await mount(source);
  type('hello');
  await vi.waitFor(() => { expect(send().disabled).toBe(false); expect(reason()).not.toBe(EN); });
  submit();
  await vi.waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
  await new Promise(r => setTimeout(r, 50));
  expect(approve).toHaveBeenCalledTimes(1);
  expect(sent).not.toHaveBeenCalled();
});

it('a registered phone sends once its own approval gave it a grant', async () => {
  const source = sampleSource(); noGrant(source); registered(source); grantOnApprove(source);
  const sent = vi.spyOn(source, 'send');
  await mount(source);
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(source.relationApprove).toHaveBeenCalledTimes(1));
  // The approved message goes on its own, or on the next press.
  await new Promise(r => setTimeout(r, 100));
  if (sent.mock.calls.length === 0) {
    if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value) type('hello');
    await vi.waitFor(() => expect(send().disabled).toBe(false));
    submit();
  }
  await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(reason()).not.toBe(EN);
});

it('an unregistered phone with no scope and no grant still waits, and asks for no approval', async () => {
  const source = sampleSource(); noGrant(source);
  const approve = vi.spyOn(source, 'relationApprove');
  const sent = vi.spyOn(source, 'send');
  await mount(source);
  type('hello');
  await waitGrey();
  submit();
  await new Promise(r => setTimeout(r, 50));
  expect(approve).not.toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
});

it('a registered phone whose press would not be an approval (a line looks open) still waits with no grant', async () => {
  const source = sampleSource(); noGrant(source); registered(source);
  source.spendStatus = async () => ({ state: 'open', basis: null, open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }) as never;
  const approve = vi.spyOn(source, 'relationApprove');
  const sent = vi.spyOn(source, 'send');
  await mount(source);
  type('hello');
  await waitGrey();
  submit();
  await new Promise(r => setTimeout(r, 50));
  expect(approve).not.toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
});

it('after the box refused its approval, a registered phone may approve again', async () => {
  const source = sampleSource(); noGrant(source); registered(source);
  let calls = 0;
  const approve = source.relationApprove.bind(source);
  source.relationApprove = vi.fn(async (...args: Parameters<Source['relationApprove']>) => {
    calls += 1;
    if (calls === 1) throw { code: 'spend_refused', message: 'refused' };
    return approve(...args);
  }) as never;
  const sent = vi.spyOn(source, 'send');
  await mount(source, { spendScoped: () => true });
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(calls).toBe(1));
  await new Promise(r => setTimeout(r, 50));
  // The refusal holds a send, not this phone's own approval: the next press asks again.
  if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value) type('hello');
  await vi.waitFor(() => { expect(send().disabled).toBe(false); expect(reason()).not.toBe(EN); });
  submit();
  await vi.waitFor(() => expect(calls).toBe(2));
  expect(sent).not.toHaveBeenCalled();
});

// A box that refuses this phone's own approval for a reason another press can't
// change (no remote route on an older box, or its device approvals are off)
// would otherwise ask for Face ID on every press and fail the same way. The
// press stops being an approval, so Send waits with the reason, until the
// phone's device status changes.
const refuseApproval = (source: Source, code: string) => {
  let calls = 0;
  const approve = source.relationApprove.bind(source);
  source.relationApprove = vi.fn(async (...args: Parameters<Source['relationApprove']>) => {
    calls += 1;
    if (calls === 1) throw { code, message: 'refused' };
    return approve(...args);
  }) as never;
  return () => calls;
};

for (const code of ['device_remote_unsupported', 'device_approvals_off']) {
  it(`after ${code}, a registered phone with no grant waits with the words instead of asking again`, async () => {
    const source = sampleSource(); noGrant(source); registered(source);
    const calls = refuseApproval(source, code);
    const sent = vi.spyOn(source, 'send');
    await mount(source);
    type('hello');
    await vi.waitFor(() => expect(send().disabled).toBe(false));
    submit();
    await vi.waitFor(() => expect(calls()).toBe(1));
    if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value) type('hello');
    await waitGrey();
    submit();
    await new Promise(r => setTimeout(r, 50));
    expect(calls()).toBe(1);
    expect(sent).not.toHaveBeenCalled();
  });
}

it('a cancelled Face ID prompt is not a refusal: the next press asks again', async () => {
  const source = sampleSource(); noGrant(source); registered(source);
  const calls = refuseApproval(source, 'device_cancelled');
  await mount(source);
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(calls()).toBe(1));
  if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value) type('hello');
  await vi.waitFor(() => { expect(send().disabled).toBe(false); expect(reason()).not.toBe(EN); });
  submit();
  await vi.waitFor(() => expect(calls()).toBe(2));
});

it('a new device status ends the hold: the next press asks again', async () => {
  const source = sampleSource(); noGrant(source);
  let fingerprint = '3F9A-12C4-77B0-E51D';
  source.deviceKeyStatus = async () => ({ available: true, state: 'registered', fingerprint, owner_action: null, expires_at_ms: null });
  const calls = refuseApproval(source, 'device_approvals_off');
  const [active, setActive] = createSignal(true);
  await mount(source, { active });
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(calls()).toBe(1));
  if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value) type('hello');
  await waitGrey();
  // The phone registers again (a new key): the app reads its device status anew.
  fingerprint = '7C2E-91D0-4B5A-3F6E';
  setActive(false);
  await new Promise(r => setTimeout(r, 20));
  setActive(true);
  if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')?.value) type('hello');
  await vi.waitFor(() => { expect(send().disabled).toBe(false); expect(reason()).not.toBe(EN); });
  submit();
  await vi.waitFor(() => expect(calls()).toBe(2));
});

it('the hold belongs to one box: on another box the next press asks again', async () => {
  const source = sampleSource(); noGrant(source); registered(source);
  const calls = refuseApproval(source, 'device_approvals_off');
  const [own, setOwn] = createSignal(SAMPLE_OWN_ID);
  await mount(source, { ownId: own });
  type('hello');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  submit();
  await vi.waitFor(() => expect(calls()).toBe(1));
  if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value) type('hello');
  await waitGrey();
  // The same key, now on another box.
  setOwn('02' + 'ab'.repeat(32));
  await vi.waitFor(() => expect(document.querySelector('[data-composer]')).not.toBeNull());
  if (!document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')?.value) type('hello');
  await vi.waitFor(() => { expect(send().disabled).toBe(false); expect(reason()).not.toBe(EN); });
  submit();
  await vi.waitFor(() => expect(calls()).toBe(2));
});

it('a box with device approvals off: the phone waits with the words, offers no setup and asks nothing', async () => {
  const source = sampleSource(); noGrant(source);
  source.deviceKeyStatus = async () => ({ available: true, state: 'off', fingerprint: null, owner_action: null, expires_at_ms: null,
    off_reason: 'seed_not_encrypted', off_message: 'Biometric approvals are off on your box.' });
  const approve = vi.spyOn(source, 'relationApprove');
  await mount(source);
  type('hello');
  await waitGrey();
  expect(document.querySelector('[data-touch-id-first]')).toBeNull();
  submit();
  await new Promise(r => setTimeout(r, 50));
  expect(approve).not.toHaveBeenCalled();
});
