import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { OwnerApprovalWait } from '../src/control/OwnerApprovals';
import { approveWhere, type ApprovalView, type ApproveWhere, type DeviceKeysView } from '../src/control/ownerApproval';

// A remote device waiting for its owner's approval says where to approve it,
// from the node's owner-device list: by name, this device left out; paused
// while a key change cools down; today's line when no device can approve.

const keys = (over: Partial<DeviceKeysView> = {}): DeviceKeysView => ({
  device_approvals: 'enabled', owner_device_count: 2,
  device_keys: [
    { key_id: 'k1', fingerprint: 'AAAA1111', name: 'Kitchen Mac', registered_at: 1 },
    { key_id: 'k2', fingerprint: 'bbbb2222', name: 'My phone', registered_at: 2 },
  ],
  ...over,
});

describe('approveWhere', () => {
  const now = 1_000_000_000_000;
  it('names the other owner devices, never this one', () => {
    expect(approveWhere(keys(), 'bbbb2222', now)).toEqual({ kind: 'devices', names: ['Kitchen Mac'] });
    expect(approveWhere(keys(), 'aaaa1111', now)).toEqual({ kind: 'devices', names: ['My phone'] });
  });
  it('an owner device without a name is still a place to approve', () => {
    expect(approveWhere(keys({ device_keys: [{ key_id: 'k1', fingerprint: 'aa', name: null, registered_at: 1 }], owner_device_count: 1 }), 'zz', now))
      .toEqual({ kind: 'devices', names: [] });
  });
  it('says none when approvals are off, only this device is an owner, or there are none', () => {
    expect(approveWhere(keys({ device_approvals: 'seed_not_encrypted' }), null, now)).toEqual({ kind: 'none' });
    expect(approveWhere(keys({ owner_device_count: 1, device_keys: [keys().device_keys[1]] }), 'bbbb2222', now)).toEqual({ kind: 'none' });
    expect(approveWhere(keys({ owner_device_count: 0, device_keys: [] }), null, now)).toEqual({ kind: 'none' });
  });
  it('a key-change pause comes first, until it ends', () => {
    expect(approveWhere(keys({ owner_key_cooldown_until: now / 1000 + 60 }), null, now)).toEqual({ kind: 'paused', untilMs: now + 60_000, boxNowMs: now });
    expect(approveWhere(keys({ owner_key_cooldown_until: now / 1000 - 1 }), 'bbbb2222', now)).toEqual({ kind: 'devices', names: ['Kitchen Mac'] });
  });
  it('unknown keys say nothing new', () => expect(approveWhere(null, null, now)).toBeNull());
  it('without this device’s fingerprint, no device is named: it could be this one', () => {
    for (const own of [null, '']) expect(approveWhere(keys(), own, now)).toEqual({ kind: 'devices', names: [] });
    // What is known without it still holds: no devices at all, or a pause.
    expect(approveWhere(keys({ owner_device_count: 0, device_keys: [] }), null, now)).toEqual({ kind: 'none' });
    expect(approveWhere(keys({ owner_key_cooldown_until: now / 1000 + 60 }), null, now)).toEqual({ kind: 'paused', untilMs: now + 60_000, boxNowMs: now });
  });
});

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); });
const NOW = 1_800_000_000_000;
const A = 'a'.repeat(64);
const view = (): ApprovalView => ({
  op_id: 'op-1', node: 'n', client_id: 'client-phone', client_pubkey: 'cd'.repeat(32), epoch: 4, grant_op: 'g-1',
  request: { kind: 'first_contact', terms: { recipient: A, max_total_msat: 14_000, budget_msat: 50_000 } },
  nonce: '11'.repeat(16), expires_at: NOW / 1000 + 200, approval_message: 'bitsov-approval-v1\nkind=first_contact',
  status: 'pending', owner_action: 'konsensus approve first-contact --op op-1',
});
function waitPanel(where: ApproveWhere | null) {
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <OwnerApprovalWait view={view()} now={NOW} status={() => new Promise<never>(() => {})}
    onApproved={vi.fn()} onStop={vi.fn()} fallback={view().owner_action} where={where} />, mount);
  return mount.querySelector('[data-owner-approval-wait]')!;
}

describe('the waiting panel says where to approve', () => {
  it('names the owner device', () => {
    const panel = waitPanel({ kind: 'devices', names: ['Kitchen Mac'] });
    expect(panel.textContent).toContain('Open BitSov on Kitchen Mac, tap your picture, then Approvals waiting.');
    expect(panel.textContent).not.toContain('Open BitSov there');
  });
  it('several devices are joined with "or"', () => {
    expect(waitPanel({ kind: 'devices', names: ['Kitchen Mac', 'My phone'] }).textContent).toContain('Open BitSov on Kitchen Mac or My phone,');
  });
  // The box counts the pause on its own clock: hours are its end time minus the box's now, never this computer's.
  it('a key-change pause is said in hours from the box’s now, whatever this computer’s clock says', () => {
    const boxNow = NOW + 5 * 3_600_000;
    const where = approveWhere({ device_approvals: 'enabled', owner_device_count: 1, device_keys: [], owner_key_cooldown_until: (boxNow + 10 * 3_600_000) / 1000 }, null, boxNow);
    expect(where).toEqual({ kind: 'paused', untilMs: boxNow + 10 * 3_600_000, boxNowMs: boxNow });
    vi.setSystemTime(NOW);
    try {
      expect(waitPanel(where).textContent).toContain('for about another 10 hours before they work again');
    } finally { vi.useRealTimers(); }
  });

  it('a key-change pause is said instead', () => {
    const text = waitPanel({ kind: 'paused', untilMs: NOW + 3_600_000 }).textContent!;
    expect(text).toMatch(/Your box must run for about another \d+ hours? before they work again\./);
    // Approved on another device: whose Mac is not known here, so no Mac is named.
    expect(text).not.toMatch(/earliest|Mac/);
  });
  it('unnamed devices, none or unknown keep the general line', () => {
    for (const where of [{ kind: 'devices', names: [] } as ApproveWhere, { kind: 'none' } as ApproveWhere, null]) {
      expect(waitPanel(where).textContent).toContain('Open BitSov there and approve it');
      dispose?.(); mount.remove();
    }
  });
  it('the command stays under Other ways only', () => {
    const panel = waitPanel({ kind: 'devices', names: ['Kitchen Mac'] });
    const command = [...panel.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent === view().owner_action);
    expect(command?.closest('details')).not.toBeNull();
  });
});
