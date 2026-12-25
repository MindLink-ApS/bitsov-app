import { beforeEach, expect, it, vi } from 'vitest';
import { COSTS_KEPT, forgetCosts, keptCost, reloadCostsForTests, rememberCost, wholeCost } from '../src/control/messageCosts';
import { hostSource } from '../src/control/source';

const BOX = 'ab'.repeat(32), OTHER = 'cd'.repeat(32);
beforeEach(() => { localStorage.clear(); reloadCostsForTests(); });

it('is a sum only when every part is known', () => {
  expect(wholeCost({ amount_msat: 1000, fee_paid_msat: 5 })).toBe(1005);
  expect(wholeCost({ amount_msat: 1000, fee_paid_msat: 0, readmission_msat: 4000 })).toBe(5000);
  // No fee told, no amount told, or a figure that cannot be one: no sum, and never the price alone.
  expect(wholeCost({ amount_msat: 1000 })).toBeNull();
  expect(wholeCost({ fee_paid_msat: 5 })).toBeNull();
  expect(wholeCost({ amount_msat: null, fee_paid_msat: 5 })).toBeNull();
  expect(wholeCost({ amount_msat: 1000, fee_paid_msat: -1 })).toBeNull();
  expect(wholeCost({ amount_msat: Number.MAX_SAFE_INTEGER, fee_paid_msat: 1 })).toBeNull();
});

it('keeps the sum over a new start, for its own box only, and nothing for a message whose fee was not told', () => {
  rememberCost(BOX, 'a', { amount_msat: 1000, fee_paid_msat: 5 });
  rememberCost(BOX, 'b', { amount_msat: 1000 });
  rememberCost('', 'c', { amount_msat: 1000, fee_paid_msat: 5 });
  reloadCostsForTests();
  expect(keptCost(BOX.toUpperCase(), 'a')).toBe(1005);
  expect(keptCost(OTHER, 'a')).toBeNull();
  expect(keptCost(BOX, 'b')).toBeNull();
  // An id and a sum is all there is: no text, no name, no person.
  expect(Object.values(localStorage)).toEqual(['[["a",1005]]']);
});

it('is deleted when the box is forgotten, and only then', async () => {
  rememberCost(BOX, 'a', { amount_msat: 1000, fee_paid_msat: 5 });
  localStorage.setItem('other', 'stays');
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: () => Promise.reject('busy') });
  await expect(hostSource.remoteAccessForget()).rejects.toBe('busy');
  expect(keptCost(BOX, 'a')).toBe(1005);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: () => Promise.resolve() });
  rememberCost(OTHER, 'b', { amount_msat: 1000, fee_paid_msat: 7 });
  await hostSource.remoteAccessForget(BOX.toUpperCase());
  // Only the box that was forgotten: another box's are another box's.
  expect(keptCost(BOX, 'a')).toBeNull();
  expect(keptCost(OTHER, 'b')).toBe(1007);
  reloadCostsForTests();
  expect([keptCost(BOX, 'a'), keptCost(OTHER, 'b')]).toEqual([null, 1007]);
  // Without a word of which box it was, everything goes: nothing of it may stay behind.
  await hostSource.remoteAccessForget();
  vi.unstubAllGlobals();
  expect(keptCost(OTHER, 'b')).toBeNull();
  expect(Object.keys(localStorage)).toEqual(['other']);
  forgetCosts();
});

it('keeps the newest, and reads nothing out of a damaged store', () => {
  for (let i = 0; i <= COSTS_KEPT; i++) rememberCost(BOX, `m${i}`, { amount_msat: 1000, fee_paid_msat: 0 });
  reloadCostsForTests();
  expect(keptCost(BOX, 'm0')).toBeNull();
  expect(keptCost(BOX, `m${COSTS_KEPT}`)).toBe(1000);
  localStorage.setItem(`bitsov.message-costs.v1.${BOX}`, '[["x","1000"],["y",-1],["z",2000],7]');
  reloadCostsForTests();
  expect([keptCost(BOX, 'x'), keptCost(BOX, 'y'), keptCost(BOX, 'z')]).toEqual([null, null, 2000]);
});

it('deletes every box’s when all of them are to go', () => {
  for (const box of [BOX, OTHER]) rememberCost(box, 'a', { amount_msat: 1000, fee_paid_msat: 5 });
  forgetCosts();
  reloadCostsForTests();
  expect([keptCost(BOX, 'a'), keptCost(OTHER, 'a')]).toEqual([null, null]);
});

it('a change of box takes what this device kept of the old one, once the host has taken the new', async () => {
  const OLD = '11'.repeat(32), NEW = '22'.repeat(32); let fail = true;
  vi.doMock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => { if (fail) throw new Error('no'); return { endpoint: 'x', node_id_fingerprint: `${NEW.slice(0, 8)}…${NEW.slice(-8)}`, restart_required: false }; } }));
  vi.resetModules();
  const { hostSource } = await import('../src/control/source'), costs = await import('../src/control/messageCosts'), seen = await import('../src/control/walletSeen');
  for (const box of [OLD, NEW]) { costs.rememberCost(box, 'm', { amount_msat: 1000, fee_paid_msat: 0 }); seen.rememberSeen(box, { sats: 5, at: 1 }); }
  await expect(hostSource.remoteAccessReplace('link')).rejects.toThrow('no');
  expect(costs.keptCost(OLD, 'm')).toBe(1000);
  fail = false; await hostSource.remoteAccessReplace('link');
  expect([costs.keptCost(OLD, 'm'), costs.keptCost(NEW, 'm')]).toEqual([null, 1000]);
  expect([seen.lastSeen(OLD), seen.lastSeen(NEW)?.sats]).toEqual([null, 5]);
  vi.doUnmock('@tauri-apps/api/core'); vi.resetModules();
});

it('a phone paired to another box keeps no last figure of the old one; a computer keeps its own', async () => {
  const OLD = '11'.repeat(32), NEW = '22'.repeat(32);
  vi.doMock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => ({ endpoint: 'x', node_id_fingerprint: `${NEW.slice(0, 8)}…${NEW.slice(-8)}`, restart_required: false }) }));
  for (const [agent, kept] of [['Mozilla/5.0 (Macintosh)', 5], ['Mozilla/5.0 (iPhone)', null]] as const) {
    vi.resetModules();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    const { hostSource } = await import('../src/control/source'), seen = await import('../src/control/walletSeen');
    seen.rememberSeen(NEW, { sats: 6, at: 1 }); seen.rememberSeen(OLD, { sats: 5, at: 1 });
    await hostSource.remoteAccessImport('link');
    expect([seen.lastSeen(OLD)?.sats ?? null, seen.lastSeen(NEW)?.sats], agent).toEqual([kept, 6]);
    expect(seen.lastSeenHere()?.sats ?? null, agent).toBe(kept);
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
  vi.doUnmock('@tauri-apps/api/core'); vi.resetModules();
});
