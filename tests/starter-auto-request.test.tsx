import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { StarterAutoRequest, StarterBalance, starterReadFor } from '../src/control/StarterBalance';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { markLocalSetupCompleted, resetLocalSetupCompletedForTests } from '../src/control/setupSession';
import type { StarterStatus } from '../src/control/starter';
import { setLanguagePref } from '../src/i18n';
import { setDenom } from '../src/control/prefs';

const ID = '12345678-1234-4234-8234-123456789abc';
const empty: StarterStatus = { state: 'not_requested', hub_configured: true };
const pending: StarterStatus = { ...empty, state: 'requested', request_id: ID, verified: false };
let dispose: (() => void) | undefined;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

type MountOptions = {
  auto?: boolean;
  setupDone?: boolean;
  enabled?: boolean;
  network?: string | null;
  capabilities?: string[];
  nodeId?: string;
};

function mountAuto(
  status: StarterStatus | (() => Promise<StarterStatus>) = empty,
  options: MountOptions = {},
  request = vi.fn(async (id: string): Promise<StarterStatus> => ({ ...pending, request_id: id })),
) {
  const current = vi.fn(typeof status === 'function' ? status : async () => status);
  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterAutoRequest
      auto={'auto' in options ? options.auto : true}
      setupDone={'setupDone' in options ? options.setupDone : true}
      enabled={'enabled' in options ? options.enabled : true}
      network={'network' in options ? options.network : 'signet'}
      capabilities={'capabilities' in options ? options.capabilities : ['starter_channel_request_v1']}
      nodeId={'nodeId' in options ? options.nodeId! : 'node-a'}
      api={{ current, request }}
    />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  return { current, request };
}

beforeEach(() => { setLanguagePref('en'); setDenom('sats'); });
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = '';
  resetLocalSetupCompletedForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('does not call current() or request() when auto flag is off', async () => {
  const api = mountAuto(empty, { auto: false });
  await flush();
  expect(host.textContent).toBe('');
  expect(host.childElementCount).toBe(0);
  expect(api.current).not.toHaveBeenCalled();
  expect(api.request).not.toHaveBeenCalled();
});

it('uses the build flag when no auto override is supplied', async () => {
  vi.stubEnv('VITE_STARTER_AUTO', '0');
  const off = mountAuto(empty, { auto: undefined, enabled: true });
  await flush();
  expect(off.current).not.toHaveBeenCalled();
  expect(off.request).not.toHaveBeenCalled();
  dispose!();

  vi.stubEnv('VITE_STARTER_AUTO', '1');
  vi.stubEnv('VITE_STARTER_BALANCE', '0');
  const balanceOff = mountAuto(empty, { auto: undefined, enabled: undefined });
  await flush();
  expect(balanceOff.current).not.toHaveBeenCalled();
  expect(balanceOff.request).not.toHaveBeenCalled();
  dispose!();

  vi.stubEnv('VITE_STARTER_AUTO', '1');
  vi.stubEnv('VITE_STARTER_BALANCE', '1');
  const on = mountAuto(empty, { auto: undefined, enabled: undefined });
  await flush();
  expect(on.current).toHaveBeenCalledTimes(1);
  expect(on.request).toHaveBeenCalledTimes(1);
});

it('writes marker and request id before calling request() once when eligible and not_requested', async () => {
  let savedBeforeRequest: string | null = null;
  let markerBeforeRequest: string | null = null;
  const request = vi.fn(async (id: string) => {
    savedBeforeRequest = localStorage.getItem('bitsov.starter-request.node-a');
    markerBeforeRequest = localStorage.getItem('bitsov.starter-auto.node-a');
    return { ...pending, request_id: id };
  });
  const api = mountAuto(empty, {}, request);
  await flush();
  expect(host.textContent).toBe('');
  expect(host.childElementCount).toBe(0);
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
  const id = request.mock.calls[0][0];
  expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  expect(savedBeforeRequest).toBe(id);
  expect(markerBeforeRequest).not.toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(id);
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).not.toBeNull();
});

it('asks again on a second mount (a restart) for the same nodeId with the same id, never a new one', async () => {
  const first = mountAuto(empty);
  await flush();
  expect(first.request).toHaveBeenCalledTimes(1);
  const id = first.request.mock.calls[0][0];
  dispose!();

  // The box never stored it (it still says not_requested): the same id is asked again.
  const second = mountAuto(empty);
  await flush();
  expect(second.request).toHaveBeenCalledTimes(1);
  expect(second.request.mock.calls[0][0]).toBe(id);
  dispose!();

  const otherNode = mountAuto(empty, { nodeId: 'node-b' });
  await flush();
  expect(otherNode.request).toHaveBeenCalledTimes(1);
});

it.each([
  ['state requested', { ...pending, state: 'requested' as const }],
  ['state opening', { ...pending, state: 'opening' as const }],
  ['state ready', { ...pending, state: 'ready' as const, verified: true }],
  ['state refused', { ...pending, state: 'refused' as const }],
  ['hub_configured false', { state: 'not_requested' as const, hub_configured: false }],
])('does not request when %s', async (_label, status) => {
  const api = mountAuto(status);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).toBeNull();
});

it('asks with a saved id that the box has not shown, never with a new one', async () => {
  localStorage.setItem('bitsov.starter-request.node-a', ID);
  const api = mountAuto(empty);
  await flush();
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(api.request).toHaveBeenCalledWith(ID);
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(ID);
});

it.each([
  [{ enabled: false }],
  [{ network: 'mainnet' }],
  [{ network: 'regtest' }],
  [{ network: 'unknown' }],
  [{ network: null }],
  [{ capabilities: [] }],
  [{ capabilities: undefined }],
  [{ nodeId: '' }],
])('does not discover or request when ineligible: %j', async options => {
  const api = mountAuto(empty, options);
  await flush();
  expect(api.current).not.toHaveBeenCalled();
  expect(api.request).not.toHaveBeenCalled();
});

it('does not request when localStorage.setItem throws on marker write', async () => {
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
  // happy-dom's Storage proxy keeps the spied method after vi.restoreAllMocks(),
  // so reset it to the real implementation before later tests use storage.
  try {
    const api = mountAuto(empty);
    await flush();
    expect(api.current).toHaveBeenCalledTimes(1);
    expect(api.request).not.toHaveBeenCalled();
  } finally { setItem.mockReset(); }
});

it('does not request when localStorage.setItem throws on request id write', async () => {
  const realSetItem = Storage.prototype.setItem;
  let calls = 0;
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    calls += 1;
    if (calls === 2) throw new Error('full');
    return realSetItem.call(this, k, v);
  });
  try {
    const api = mountAuto(empty);
    await flush();
    expect(api.current).toHaveBeenCalledTimes(1);
    expect(api.request).not.toHaveBeenCalled();
    expect(localStorage.getItem('bitsov.starter-auto.node-a')).not.toBeNull();
    expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
  } finally { setItem.mockReset(); }
});

it('fails silently with no retry when request() rejects and releases inFlight', async () => {
  vi.useFakeTimers();
  const request = vi.fn(async (_id: string): Promise<StarterStatus> => { throw new Error('network down'); });
  const api = mountAuto(empty, {}, request);
  await flush();
  await vi.advanceTimersByTimeAsync(15000);
  await flush();
  expect(api.request).toHaveBeenCalledTimes(1);
  const autoId = request.mock.calls[0][0];
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(autoId);
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).not.toBeNull();
  dispose!();

  // Confirm inFlight was released: StarterStep can read current() and manually replay the saved id.
  const replay = vi.fn(async (id: string) => ({ ...pending, request_id: id }));
  const stepHost = document.createElement('div');
  document.body.append(stepHost);
  const unmountStep = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => empty, request: replay }} />
  ), stepHost);
  dispose = () => { unmountStep(); stepHost.remove(); };
  await flush();
  const button = stepHost.querySelector('button');
  expect(button?.textContent).toBe('Retry request');
  button!.click();
  await flush();
  expect(replay).toHaveBeenCalledWith(autoId);
});

it('fails silently when current() rejects', async () => {
  const api = mountAuto(async () => { throw new Error('404'); });
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).toBeNull();
});

it('does not request when unmounted before current() resolves', async () => {
  let resolveCurrent!: (status: StarterStatus) => void;
  const api = mountAuto(() => new Promise<StarterStatus>(resolve => { resolveCurrent = resolve; }));
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  dispose!();
  dispose = undefined;
  resolveCurrent(empty);
  await flush();
  expect(api.request).not.toHaveBeenCalled();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
});

it('lets StarterStep mounted after an automatic request show requested state and no Get button', async () => {
  let nodeStatus: StarterStatus = empty;
  const current = vi.fn(async () => nodeStatus);
  const request = vi.fn(async (id: string) => {
    nodeStatus = { ...empty, state: 'requested', request_id: id, verified: false };
    return nodeStatus;
  });
  const sharedApi = { current, request };

  const autoHost = document.createElement('div');
  document.body.append(autoHost);
  const unmountAuto = render(() => (
    <StarterAutoRequest auto setupDone enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a" api={sharedApi} />
  ), autoHost);
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  const autoId = request.mock.calls[0][0];
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(autoId);
  unmountAuto();
  autoHost.remove();

  host = document.createElement('div');
  document.body.append(host);
  const unmountStep = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a" api={sharedApi} />
  ), host);
  dispose = () => { unmountStep(); host.remove(); };
  await flush();
  expect(host.textContent).toContain('Requested');
  expect(host.textContent).not.toContain('Get starter balance');
  expect(host.querySelector('button')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(autoId);
});

it('holds the shared inFlight lock while request() is pending and releases it in finally', async () => {
  let resolveReq!: (status: StarterStatus) => void;
  const autoRequest = vi.fn((_id: string) => new Promise<StarterStatus>(resolve => { resolveReq = resolve; }));
  const autoCurrent = vi.fn(async () => empty);
  const autoHost = document.createElement('div');
  document.body.append(autoHost);
  const unmountAuto = render(() => (
    <StarterAutoRequest auto setupDone enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: autoCurrent, request: autoRequest }} />
  ), autoHost);
  await flush();
  expect(autoRequest).toHaveBeenCalledTimes(1);

  const stepCurrent = vi.fn(async () => empty);
  const stepHost = document.createElement('div');
  document.body.append(stepHost);
  const unmountStep = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: stepCurrent, request: async () => pending }} />
  ), stepHost);
  dispose = () => { unmountStep(); stepHost.remove(); unmountAuto(); autoHost.remove(); };
  await flush();
  expect(stepCurrent).not.toHaveBeenCalled();

  const id = autoRequest.mock.calls[0][0];
  resolveReq({ ...pending, request_id: id });
  await flush();
  unmountStep();
  stepHost.remove();

  const stepCurrentAfter = vi.fn(async () => ({ ...pending, request_id: id }));
  const stepHostAfter = document.createElement('div');
  document.body.append(stepHostAfter);
  const unmountAfter = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: stepCurrentAfter, request: async () => pending }} />
  ), stepHostAfter);
  dispose = () => { unmountAfter(); stepHostAfter.remove(); unmountAuto(); autoHost.remove(); };
  await flush();
  expect(stepCurrentAfter).toHaveBeenCalledTimes(1);
});

it('triggers automatically from Shell only when flags are on and local setup completed for this node', async () => {
  const setupSource = async () => {
    const source = sampleSource();
    const overview = await source.nodeOverview();
    source.nodeOverview = async () => ({ ...overview, network: 'signet', capabilities: ['starter_channel_request_v1'] });
    const starterCurrent = vi.fn(async () => empty);
    const starterRequest = vi.fn(async (_nodeId: string, id: string) => ({ ...pending, request_id: id }));
    source.starterCurrent = starterCurrent;
    source.starterRequest = starterRequest;
    return { source, starterCurrent, starterRequest };
  };

  vi.stubEnv('VITE_STARTER_BALANCE', '1');
  vi.stubEnv('VITE_STARTER_AUTO', '0');
  markLocalSetupCompleted(SAMPLE_OWN_ID);
  const off = await setupSource();
  host = document.createElement('div');
  document.body.append(host);
  let unmount = render(() => (
    <ControlCenter source={off.source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();
  expect(off.starterCurrent).not.toHaveBeenCalled();
  expect(off.starterRequest).not.toHaveBeenCalled();
  dispose!();

  resetLocalSetupCompletedForTests();
  vi.stubEnv('VITE_STARTER_AUTO', '1');
  const withoutSetup = await setupSource();
  host = document.createElement('div');
  document.body.append(host);
  unmount = render(() => (
    <ControlCenter source={withoutSetup.source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();
  expect(withoutSetup.starterCurrent).not.toHaveBeenCalled();
  expect(withoutSetup.starterRequest).not.toHaveBeenCalled();
  dispose!();

  markLocalSetupCompleted(SAMPLE_OWN_ID.toUpperCase());
  const on = await setupSource();
  host = document.createElement('div');
  document.body.append(host);
  unmount = render(() => (
    <ControlCenter source={on.source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await vi.waitFor(() => expect(on.starterRequest).toHaveBeenCalledTimes(1));
  expect(on.starterCurrent).toHaveBeenCalledTimes(1);
  expect(on.starterCurrent).toHaveBeenCalledWith(SAMPLE_OWN_ID);
  expect(on.starterRequest).toHaveBeenCalledWith(SAMPLE_OWN_ID, localStorage.getItem(`bitsov.starter-request.${SAMPLE_OWN_ID}`));
});

it('starterReadFor passes network and capabilities only from an overview of the same node', () => {
  const read = { node_id: 'NODE-A', network: 'signet', capabilities: ['starter_channel_request_v1'] };
  expect(starterReadFor('node-a', read)).toEqual({ network: 'signet', capabilities: ['starter_channel_request_v1'] });
  expect(starterReadFor('node-b', read)).toEqual({});
  expect(starterReadFor('node-a', { ...read, node_id: null })).toEqual({});
  expect(starterReadFor('', read)).toEqual({});
  expect(starterReadFor('node-a', null)).toEqual({});
  expect(starterReadFor('node-a', { ...read, capabilities: null })).toEqual({ network: 'signet', capabilities: undefined });
});

it('does not start the starter request from Shell on an overview read from another node', async () => {
  vi.stubEnv('VITE_STARTER_BALANCE', '1');
  vi.stubEnv('VITE_STARTER_AUTO', '1');
  markLocalSetupCompleted(SAMPLE_OWN_ID);
  const mountWith = async (overviewNodeId: string) => {
    const source = sampleSource();
    const overview = await source.nodeOverview();
    source.nodeOverview = async () => ({
      ...overview, node_id: overviewNodeId, network: 'signet', capabilities: ['starter_channel_request_v1'],
    });
    const starterCurrent = vi.fn(async () => empty);
    const starterRequest = vi.fn(async (_nodeId: string, id: string) => ({ ...pending, request_id: id }));
    source.starterCurrent = starterCurrent;
    source.starterRequest = starterRequest;
    host = document.createElement('div');
    document.body.append(host);
    const unmount = render(() => (
      <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />
    ), host);
    dispose = () => { unmount(); host.remove(); };
    return { starterCurrent, starterRequest };
  };

  // A stale read from another node: signet and capable, but not this node.
  const other = await mountWith('02' + 'ab'.repeat(32));
  await flush();
  expect(other.starterCurrent).not.toHaveBeenCalled();
  expect(other.starterRequest).not.toHaveBeenCalled();
  dispose!();
  dispose = undefined;

  // Control: the same read from this node (any case) does start it.
  const own = await mountWith(SAMPLE_OWN_ID.toUpperCase());
  await vi.waitFor(() => expect(own.starterRequest).toHaveBeenCalledTimes(1));
  expect(own.starterCurrent).toHaveBeenCalledWith(SAMPLE_OWN_ID);
});

it('retries after current() rejects and requests once when eligible on the next tick', async () => {
  vi.useFakeTimers();
  let calls = 0;
  const api = mountAuto(async () => {
    calls += 1;
    if (calls === 1) throw new Error('starting');
    return empty;
  });
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(5000);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(2);
  expect(api.request).toHaveBeenCalledTimes(1);

  // The next ask waits a minute, whatever the reads in between say.
  await vi.advanceTimersByTimeAsync(15000);
  await flush();
  expect(api.request).toHaveBeenCalledTimes(1);
});

it('retries while hub_configured is false and requests once when it becomes true', async () => {
  vi.useFakeTimers();
  let configured = false;
  const api = mountAuto(async () => ({ state: 'not_requested', hub_configured: configured }));
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();

  configured = true;
  await vi.advanceTimersByTimeAsync(5000);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(2);
  expect(api.request).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(15000);
  await flush();
  expect(api.request).toHaveBeenCalledTimes(1);
});

it('never asks while the box works on a request (state requested), and keeps reading', async () => {
  vi.useFakeTimers();
  const api = mountAuto(pending);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
  await flush();
  expect(api.current.mock.calls.length).toBeGreaterThan(1);
  expect(api.request).not.toHaveBeenCalled();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).toBeNull();
});

it('reads every 30 seconds after the first 10 minutes and never asks while no hub is configured', async () => {
  vi.useFakeTimers();
  const api = mountAuto({ state: 'not_requested', hub_configured: false });
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
  await flush();
  const first = api.current.mock.calls.length;
  expect(first).toBeGreaterThanOrEqual(119);
  expect(api.request).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
  await flush();
  expect(api.current.mock.calls.length - first).toBeLessThanOrEqual(11);
  expect(api.request).not.toHaveBeenCalled();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).toBeNull();
});

it('stops reading and does not request when unmounted between reads', async () => {
  vi.useFakeTimers();
  let configured = false;
  const api = mountAuto(async () => ({ state: 'not_requested', hub_configured: configured }));
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();

  configured = true;
  dispose!();
  dispose = undefined;

  await vi.advanceTimersByTimeAsync(15000);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).toBeNull();
});

it('never runs two current() reads at the same time when a read spans ticks', async () => {
  vi.useFakeTimers();
  let inProgress = 0;
  let maxConcurrent = 0;
  let resolveFirst!: (status: StarterStatus) => void;
  let calls = 0;
  const api = mountAuto(() => {
    calls += 1;
    inProgress += 1;
    maxConcurrent = Math.max(maxConcurrent, inProgress);
    if (calls === 1) {
      return new Promise<StarterStatus>(resolve => {
        resolveFirst = status => { inProgress -= 1; resolve(status); };
      });
    }
    return Promise.resolve(empty).finally(() => { inProgress -= 1; });
  });
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(10000);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(maxConcurrent).toBe(1);

  resolveFirst({ state: 'not_requested', hub_configured: false });
  await flush();

  await vi.advanceTimersByTimeAsync(5000);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(2);
  expect(maxConcurrent).toBe(1);
  expect(api.request).toHaveBeenCalledTimes(1);
});

it('asks with a saved id that appears between undecided reads', async () => {
  vi.useFakeTimers();
  let configured = false;
  const api = mountAuto(async () => ({ state: 'not_requested', hub_configured: configured }));
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);

  localStorage.setItem('bitsov.starter-request.node-a', ID);
  configured = true;
  await vi.advanceTimersByTimeAsync(5000);
  await flush();
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(api.request).toHaveBeenCalledWith(ID);
});

it('persists an adopted request id so a later StarterStep reaches ready cleanly', async () => {
  const adoptedId = '87654321-4321-4321-8321-cba987654321';
  const request = vi.fn(async (_id: string): Promise<StarterStatus> => ({
    ...empty, state: 'requested', request_id: adoptedId, verified: false,
  }));
  mountAuto(empty, {}, request);
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).not.toBe(adoptedId);
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(adoptedId);
  dispose!();

  const ready: StarterStatus = { ...empty, state: 'ready', request_id: adoptedId, verified: true, push_sats: 10000 };
  host = document.createElement('div');
  document.body.append(host);
  const unmountStep = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => ready, request: vi.fn(async () => ready) }} />
  ), host);
  dispose = () => { unmountStep(); host.remove(); };
  await flush();
  expect(host.textContent).toContain('Ready');
  expect(host.textContent).not.toContain('Could not confirm the request.');
  expect(host.querySelector('.err-note')).toBeNull();
  expect(host.querySelector('button')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
});

it('removes the stored key when POST returns an already-terminal verified ready with another id', async () => {
  const otherId = '87654321-4321-4321-8321-cba987654321';
  const ready: StarterStatus = { ...empty, state: 'ready', request_id: otherId, verified: true, push_sats: 10000 };
  const request = vi.fn(async (_id: string): Promise<StarterStatus> => ready);
  mountAuto(empty, {}, request);
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).not.toBe(otherId);
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).not.toBeNull();
  dispose!();

  host = document.createElement('div');
  document.body.append(host);
  const unmountStep = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => ready, request: vi.fn(async () => ready) }} />
  ), host);
  dispose = () => { unmountStep(); host.remove(); };
  await flush();
  expect(host.textContent).toContain('Ready');
  expect(host.textContent).not.toContain('Could not confirm the request.');
  expect(host.querySelector('.err-note')).toBeNull();
  expect(host.querySelector('button')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
});

it('removes the stored key, keeps the auto marker and never asks again after a final refusal it cannot word', async () => {
  vi.useFakeTimers();
  const refused: StarterStatus = { ...empty, state: 'refused', request_id: ID, retry_allowed: false };
  let box: StarterStatus = empty;
  const request = vi.fn(async (_id: string): Promise<StarterStatus> => { box = refused; return refused; });
  const first = mountAuto(async () => box, {}, request);
  await flush();
  expect(first.request).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).not.toBeNull();

  await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
  await flush();
  expect(first.request).toHaveBeenCalledTimes(1);
  dispose!();

  // After a restart (the setup flag gone) the marker brings the step back; the box's answer still ends it.
  const second = mountAuto(refused, { setupDone: false });
  await flush();
  await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
  await flush();
  expect(second.current).toHaveBeenCalledTimes(1);
  expect(second.request).not.toHaveBeenCalled();
});

it('ignores storage failures silently when reconciling the automatic POST response', async () => {
  const adoptedId = '87654321-4321-4321-8321-cba987654321';
  const realSetItem = Storage.prototype.setItem;
  let calls = 0;
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    calls += 1;
    if (calls === 3) throw new Error('full');
    return realSetItem.call(this, k, v);
  });
  try {
    const request = vi.fn(async (_id: string): Promise<StarterStatus> => ({
      ...empty, state: 'requested', request_id: adoptedId, verified: false,
    }));
    const api = mountAuto(empty, {}, request);
    await flush();
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(request.mock.calls[0][0]);
  } finally { setItem.mockReset(); }
});

it('does not read or request when auto flag is on and eligible but setup has not completed for that node', async () => {
  vi.stubEnv('VITE_STARTER_AUTO', '1');
  vi.stubEnv('VITE_STARTER_BALANCE', '1');
  const api = mountAuto(empty, { auto: undefined, enabled: undefined, setupDone: undefined, nodeId: 'node-a' });
  await flush();
  expect(api.current).not.toHaveBeenCalled();
  expect(api.request).not.toHaveBeenCalled();
});

it('does not read or request when setup completed only for another node id', async () => {
  markLocalSetupCompleted('node-other');
  const api = mountAuto(empty, { setupDone: undefined, nodeId: 'node-a' });
  await flush();
  expect(api.current).not.toHaveBeenCalled();
  expect(api.request).not.toHaveBeenCalled();
});

it('requests once when setup completed for this node regardless of letter case', async () => {
  markLocalSetupCompleted('NoDe-A');
  const first = mountAuto(empty, { setupDone: undefined, nodeId: 'node-a' });
  await flush();
  expect(first.current).toHaveBeenCalledTimes(1);
  expect(first.request).toHaveBeenCalledTimes(1);
  dispose!();

  markLocalSetupCompleted('node-b');
  const second = mountAuto(empty, { setupDone: undefined, nodeId: 'NODE-B' });
  await flush();
  expect(second.current).toHaveBeenCalledTimes(1);
  expect(second.request).toHaveBeenCalledTimes(1);
});

it('does not read or request when a declined key is already present', async () => {
  localStorage.setItem('bitsov.starter-declined.node-a', '1');
  markLocalSetupCompleted('node-a');
  const api = mountAuto(empty, { setupDone: undefined, nodeId: 'node-a' });
  await flush();
  expect(api.current).not.toHaveBeenCalled();
  expect(api.request).not.toHaveBeenCalled();
  expect(localStorage.getItem('bitsov.starter-auto.node-a')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
});

it('stops reading for good when a declined key appears between undecided reads', async () => {
  vi.useFakeTimers();
  const api = mountAuto({ state: 'not_requested', hub_configured: false });
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);

  localStorage.setItem('bitsov.starter-declined.node-a', '1');
  await vi.advanceTimersByTimeAsync(15000);
  await flush();
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.request).not.toHaveBeenCalled();
});

it.each([
  ['en', 'Not now', 'You can still ask for your starter balance here later.', 'Get starter balance'],
  ['da', 'Ikke nu', 'Du kan stadig anmode om din startsaldo her senere.', 'Hent startsaldo'],
] as const)('shows quiet Not now in wallet step when auto flag is on (%s), records decline, and keeps manual request', async (locale, notNowLabel, hintText, getLabel) => {
  setLanguagePref(locale);
  vi.stubEnv('VITE_STARTER_AUTO', '1');
  const request = vi.fn(async (id: string) => ({ ...pending, request_id: id }));
  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => empty, request }} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();

  const buttons = [...host.querySelectorAll('button')];
  expect(buttons).toHaveLength(2);
  expect(buttons[0].textContent).toBe(getLabel);
  expect(buttons[1].textContent).toBe(notNowLabel);
  expect(buttons[1].className).toContain('quiet');
  expect(host.querySelector('[data-starter-declined]')).toBeNull();

  buttons[1].click();
  await flush();

  expect(localStorage.getItem('bitsov.starter-declined.node-a')).toBe('1');
  expect(request).not.toHaveBeenCalled();
  expect(host.querySelector('[data-starter-decline]')).toBeNull();
  expect(host.querySelector('[data-starter-declined]')?.textContent).toBe(hintText);
  expect(host.querySelectorAll('button')).toHaveLength(1);
  expect(host.querySelector('button')?.textContent).toBe(getLabel);

  // Automatic request respects the recorded decline even when setup completed for this node.
  markLocalSetupCompleted('node-a');
  const autoCurrent = vi.fn(async () => empty);
  const autoRequest = vi.fn(async (id: string) => ({ ...pending, request_id: id }));
  const autoHost = document.createElement('div');
  document.body.append(autoHost);
  const unmountAuto = render(() => (
    <StarterAutoRequest enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: autoCurrent, request: autoRequest }} />
  ), autoHost);
  await flush();
  expect(autoCurrent).not.toHaveBeenCalled();
  expect(autoRequest).not.toHaveBeenCalled();
  unmountAuto();
  autoHost.remove();

  // Owner can still request by hand after choosing Not now.
  host.querySelector('button')!.click();
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[data-starter-declined]')).toBeNull();
});

it('shows the existing storage error and changes nothing else when Not now fails to write storage', async () => {
  vi.stubEnv('VITE_STARTER_AUTO', '1');
  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => empty, request: vi.fn(async () => pending) }} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();

  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
  try {
    host.querySelector<HTMLButtonElement>('[data-starter-decline]')!.click();
    await flush();
    expect(host.textContent).toContain('Could not save your request.');
    expect(host.querySelector('[data-starter-declined]')).toBeNull();
    expect(host.querySelector('[data-starter-decline]')).not.toBeNull();
    expect(host.querySelectorAll('button')).toHaveLength(2);
    expect(localStorage.getItem('bitsov.starter-declined.node-a')).toBeNull();
  } finally { setItem.mockReset(); }
});

it('does not show Not now or write declined state in wallet step when auto flag is off', async () => {
  vi.stubEnv('VITE_STARTER_AUTO', '0');
  localStorage.setItem('bitsov.starter-declined.node-a', '1');
  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => empty, request: vi.fn(async () => pending) }} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();

  expect(host.querySelectorAll('button')).toHaveLength(1);
  expect(host.querySelector('button')?.textContent).toBe('Get starter balance');
  expect(host.querySelector('[data-starter-decline]')).toBeNull();
  expect(host.querySelector('[data-starter-declined]')).toBeNull();
});

it('keeps the request button directly inside the section without a .row wrapper when auto flag is off', async () => {
  vi.stubEnv('VITE_STARTER_AUTO', '0');
  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => empty, request: vi.fn(async () => pending) }} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();

  const section = host.querySelector('section[data-starter-balance]');
  const button = host.querySelector('button.primary.soft');
  expect(section).not.toBeNull();
  expect(button).not.toBeNull();
  expect(button?.parentElement).toBe(section);
  expect(section?.querySelector('.row')).toBeNull();
});

it('shows Retry request (not Get and not Not now) in wallet step after a network-rejected auto request with auto flag on', async () => {
  vi.stubEnv('VITE_STARTER_AUTO', '1');
  vi.stubEnv('VITE_STARTER_BALANCE', '1');
  markLocalSetupCompleted('node-a');
  const failedRequest = vi.fn(async (_id: string): Promise<StarterStatus> => { throw new Error('network down'); });
  const api = mountAuto(empty, { auto: undefined, enabled: undefined, setupDone: undefined, nodeId: 'node-a' }, failedRequest);
  await flush();
  expect(api.request).toHaveBeenCalledTimes(1);
  const savedId = failedRequest.mock.calls[0][0];
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(savedId);
  dispose!();

  const replay = vi.fn(async (id: string) => ({ ...pending, request_id: id }));
  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current: async () => empty, request: replay }} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();

  const buttons = [...host.querySelectorAll('button')];
  expect(buttons).toHaveLength(1);
  expect(buttons[0].textContent).toBe('Retry request');
  expect(host.textContent).not.toContain('Get starter balance');
  expect(host.querySelector('[data-starter-decline]')).toBeNull();
  buttons[0].click();
  await flush();
  expect(replay).toHaveBeenCalledWith(savedId);
});

it('reaches ready cleanly when StarterStep stays mounted across auto POST request id adoption', async () => {
  vi.useFakeTimers();
  const adoptedId = '87654321-4321-4321-8321-cba987654321';
  let nodeStatus: StarterStatus = empty;
  let resolveAutoRequest!: (status: StarterStatus) => void;
  const current = vi.fn(async () => nodeStatus);
  const request = vi.fn((_id: string) => new Promise<StarterStatus>(resolve => { resolveAutoRequest = resolve; }));
  const sharedApi = { current, request };

  const autoHost = document.createElement('div');
  document.body.append(autoHost);
  const unmountAuto = render(() => (
    <StarterAutoRequest auto setupDone enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={sharedApi} />
  ), autoHost);
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  const writeAheadId = request.mock.calls[0][0];
  expect(writeAheadId).not.toBe(adoptedId);
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(writeAheadId);

  const stepHost = document.createElement('div');
  document.body.append(stepHost);
  const unmountStep = render(() => (
    <StarterBalance auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={sharedApi} />
  ), stepHost);
  dispose = () => { unmountStep(); stepHost.remove(); unmountAuto(); autoHost.remove(); };
  await flush();

  resolveAutoRequest({ ...empty, state: 'requested', request_id: adoptedId, verified: false });
  await flush();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(adoptedId);

  nodeStatus = { ...empty, state: 'ready', request_id: adoptedId, verified: true, push_sats: 10000 };
  await vi.advanceTimersByTimeAsync(5000);
  await flush();

  expect(current.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(request).toHaveBeenCalledTimes(1);
  expect(stepHost.textContent).toContain('Ready');
  expect(stepHost.textContent).not.toContain('Could not confirm the request.');
  expect(stepHost.querySelector('.err-note')).toBeNull();
  expect(stepHost.querySelector('button')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
});

it.each([
  ['ready', { ...empty, state: 'ready' as const, request_id: ID, verified: true, push_sats: 10000 }],
  ['refused', { ...empty, state: 'refused' as const, request_id: ID, retry_allowed: false }],
])('still shows request error and keeps stored id when a terminal %s poll carries a different id without adoption', async (_label, terminalStatus) => {
  vi.useFakeTimers();
  const storedId = '87654321-4321-4321-8321-cba987654321';
  localStorage.setItem('bitsov.starter-request.node-a', storedId);
  let nodeStatus: StarterStatus = empty;
  const current = vi.fn(async () => nodeStatus);

  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterBalance auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current, request: vi.fn(async () => pending) }} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();
  expect(current).toHaveBeenCalledTimes(1);
  expect(host.querySelector('.err-note')).toBeNull();

  nodeStatus = terminalStatus;
  await vi.advanceTimersByTimeAsync(5000);
  await flush();

  expect(current).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Could not confirm the request.');
  expect(host.querySelector('.err-note')?.textContent).toContain('Could not confirm the request.');
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(storedId);
});

it('keeps the current savedId signal if reading localStorage throws during accept()', async () => {
  vi.useFakeTimers();
  const storedId = '87654321-4321-4321-8321-cba987654321';
  localStorage.setItem('bitsov.starter-request.node-a', storedId);
  let nodeStatus: StarterStatus = empty;
  const current = vi.fn(async () => nodeStatus);

  host = document.createElement('div');
  document.body.append(host);
  const unmount = render(() => (
    <StarterBalance auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={{ current, request: vi.fn(async () => pending) }} />
  ), host);
  dispose = () => { unmount(); host.remove(); };
  await flush();

  const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  try {
    nodeStatus = { ...empty, state: 'ready', request_id: ID, verified: true, push_sats: 10000 };
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(host.querySelector('.err-note')?.textContent).toBe(
      'Could not save your request. Check your device storage before trying again.',
    );
    expect(host.textContent).not.toContain('Could not confirm the request.');
  } finally { getItem.mockReset(); }
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(storedId);
});

it('shows storage error while localStorage reads fail after auto POST adoption and clears it once storage recovers', async () => {
  vi.useFakeTimers();
  const adoptedId = '87654321-4321-4321-8321-cba987654321';
  let nodeStatus: StarterStatus = empty;
  let resolveAutoRequest!: (status: StarterStatus) => void;
  const current = vi.fn(async () => nodeStatus);
  const request = vi.fn((_id: string) => new Promise<StarterStatus>(resolve => { resolveAutoRequest = resolve; }));
  const sharedApi = { current, request };

  const autoHost = document.createElement('div');
  document.body.append(autoHost);
  const unmountAuto = render(() => (
    <StarterAutoRequest auto setupDone enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={sharedApi} />
  ), autoHost);
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  const writeAheadId = request.mock.calls[0][0];
  expect(writeAheadId).not.toBe(adoptedId);
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(writeAheadId);

  const stepHost = document.createElement('div');
  document.body.append(stepHost);
  const unmountStep = render(() => (
    <StarterBalance auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId="node-a"
      api={sharedApi} />
  ), stepHost);
  dispose = () => { unmountStep(); stepHost.remove(); unmountAuto(); autoHost.remove(); };
  await flush();

  resolveAutoRequest({ ...empty, state: 'requested', request_id: adoptedId, verified: false });
  await flush();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(adoptedId);

  const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  try {
    nodeStatus = { ...empty, state: 'ready', request_id: adoptedId, verified: true, push_sats: 10000 };
    await vi.advanceTimersByTimeAsync(5000);
    await flush();

    expect(current.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(request).toHaveBeenCalledTimes(1);
    expect(stepHost.textContent).toContain('Ready');
    expect(stepHost.querySelector('.err-note')?.textContent).toBe(
      'Could not save your request. Check your device storage before trying again.',
    );
    expect(stepHost.textContent).not.toContain('Could not confirm the request.');
    expect(stepHost.querySelector('button')).toBeNull();
  } finally { getItem.mockReset(); }

  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBe(adoptedId);

  await vi.advanceTimersByTimeAsync(5000);
  await flush();

  expect(current.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(request).toHaveBeenCalledTimes(1);
  expect(stepHost.textContent).toContain('Ready');
  expect(stepHost.querySelector('.err-note')).toBeNull();
  expect(stepHost.querySelector('button')).toBeNull();
  expect(localStorage.getItem('bitsov.starter-request.node-a')).toBeNull();
});
