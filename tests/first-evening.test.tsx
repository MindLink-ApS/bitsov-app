import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PRESETS } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_WEEKLY_BUDGET, OWNER_DEVICE_WEEKLY_BUDGET_SELF } from '../src/control/ownerApproval';
import { addRequest, inviteText } from '../src/control/addRequest';
import { rememberInvite, resetSentInvitesForTests } from '../src/control/inviteJoin';
import { setStarterHubId } from '../src/control/starterHub';
import { resetContactsForTests } from '../src/control/petnames';
import { resetSelfNamesForTests } from '../src/control/selfName';

// The first evening, from the first screen: nobody has a contact yet, the box may have a starter hub in its
// list.

const BO = 'b0'.repeat(32), ANNA = 'a5'.repeat(32), HUB = 'f1'.repeat(32), PUBLIC = '203.0.113.5:9736';
const CAPS = [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_WEEKLY_BUDGET, OWNER_DEVICE_WEEKLY_BUDGET_SELF];
const peer = (node_id: string, label: string | null = null, connected = true) => ({ node_id, addr: '0.0.0.0:0', label, connected, fingerprint: node_id.slice(0, 8), session: connected });
const hub = peer(HUB, 'Starter hub');
let dispose: (() => void) | undefined;
let mount: HTMLElement;
let peers: unknown[];
/** The hub's id as the box's overview passes it on; null: the build has none. */
let hubId: string | null;
/** The box's overview answers once this resolves. */
let overviewGate: Promise<unknown>;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const text = (s: string) => $(s)?.textContent?.trim() ?? '';
const press = async (s: string) => { await vi.waitFor(() => expect($<HTMLButtonElement>(s)?.disabled).toBe(false)); $<HTMLButtonElement>(s)!.click(); };
const settle = () => new Promise((done) => setTimeout(done, 250));

beforeEach(() => { peers = []; hubId = HUB; overviewGate = Promise.resolve(); });
afterEach(() => {
  dispose?.(); mount?.remove(); dispose = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers();
  setLanguagePref('en'); setStarterHubId(null); resetContactsForTests(); resetSelfNamesForTests(); resetSentInvitesForTests(); localStorage.clear();
});

async function start() {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const overview = source.nodeOverview.bind(source), wallet = source.wallet.bind(source);
  source.nodeOverview = async () => ({ ...await overviewGate.then(() => overview()), node_id: SAMPLE_OWN_ID, network: 'signet', capabilities: [...CAPS, 'starter_channel_request_v1'], money_ready: true, readiness: null, starter_hub_node_id: hubId });
  source.wallet = async () => { const w = await wallet(); return { ...w, channels: [{ ...w.channels[0], active: true, local_balance_msat: 5_000_000 }] }; };
  source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
  source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true, device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  source.budgetStatus = async () => ({ paused: false, waiting_for_owner: false, preset: 'careful', autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, ceiling_msat: 500000, spent_msat: 0, unsettled_msat: 0, rows: [], presets: SAMPLE_PRESETS, window_ms: 600_000, max_daily_msat: 100000000, node_grant: null }) as never;
  source.spendStatus = async () => ({ state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 }) as never;
  source.peers = async () => peers as never;
  source.rooms = async () => [];
  source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: 1000, peer_age_secs: 1, max_routing_fee_msat: 1000, peer_stale: false }) as never;
  source.accountFirstName = async () => 'Bo';
  source.introductionMine = async () => ({ endpoint: PUBLIC }) as never;
  source.inviteAddressMine = async () => null;
  source.tailscaleState = vi.fn(async () => 'missing' as const);
  source.inviteOwnAsk = vi.fn(async (r) => (r.kind === 'create'
    ? { op_id: 'o', approval_message: 'm', kind: 'invite_create', asked: { kind: 'invite_create', terms: { invitee_pubkey: r.invitee, addr: r.addr, expiry_unix: 1_900_000_000 } }, peer: r.invitee, address: r.addr, expiry_unix: 1_900_000_000 }
    : { op_id: 'o', approval_message: 'm', kind: 'invite_accept', asked: { kind: 'invite_accept', terms: { token: 't' } }, peer: ANNA, address: PUBLIC, expiry_unix: 1_900_000_000 }) as never);
  source.inviteOwnApprove = vi.fn(async () => { peers = [...peers, peer(ANNA)]; return { kind: 'invite_accept', inviter_pubkey: ANNA, addr: PUBLIC } as never; });
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  return source;
}
const paste = async (value: string) => {
  await vi.waitFor(() => expect($('[data-meet-paste]')).not.toBeNull());
  const el = $<HTMLTextAreaElement>('[data-meet-paste]')!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('the first screen', () => {
  it.each([
    ['en', 'Write to a friend who has BitSov', 'I have a code or link from a friend'],
    ['da', 'Skriv til en ven, der har BitSov', 'Jeg har en kode eller et link fra en ven'],
  ] as const)('the two buttons name what the person has in hand (%s)', async (lang, write, have) => {
    setLanguagePref(lang);
    await start();
    await vi.waitFor(() => expect(text('[data-welcome-meet="added"]')).toBe(write));
    expect(text('[data-welcome-meet="paste"]')).toBe(have);
    // The page it opens has the same words.
    await press('[data-welcome-meet="added"]');
    await vi.waitFor(() => expect(text('[data-meet-title]')).toContain(write));
  });

  it('a starter hub in the list is not a person: the first screen is still the first screen', async () => {
    peers = [hub];
    await start();
    await vi.waitFor(() => expect($('[data-welcome]')).not.toBeNull());
    await settle();
    expect($('[data-welcome]')).not.toBeNull();
    // As soon as there is a person, the app opens there as before.
    dispose!(); mount.remove(); localStorage.clear();
    peers = [hub, peer(ANNA, null, false)];
    await start();
    await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
    expect($('[data-welcome]')).toBeNull();
  });

  it('the hub is known by the id the host configures, the same one it writes into the box', () => {
    const owner = readFileSync('src-tauri/src/local_owner.rs', 'utf8');
    const host = readFileSync('src-tauri/src/app.rs', 'utf8');
    expect(owner).toContain('"hub_node_id": hub.node_id');
    expect(owner).toContain('option_env!("BITSOV_STARTER_HUB_NODE_ID")');
    expect(host).toContain('overview.starter_hub_node_id = starter_hub_node_id();');
    expect(host).toContain('local_owner::build_starter_hub().map(|hub| hub.node_id)');
    // No name decides it anywhere in the app.
    expect(readFileSync('src/control/starterHub.ts', 'utf8')).not.toContain('label');
  });

  it('a person who calls themselves "Starter hub" is a person: the app opens on them', async () => {
    peers = [peer(ANNA, 'Starter hub')];
    await start();
    await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
    expect($('[data-welcome]')).toBeNull();
    await vi.waitFor(() => expect($('[data-weekly-home]')).not.toBeNull());
  });

  it('the hub under another name is still the hub: the first screen, no weekly ask', async () => {
    peers = [peer(HUB, 'Bootstrap node')];
    await start();
    await vi.waitFor(() => expect($('[data-welcome]')).not.toBeNull());
    await settle();
    expect($('[data-welcome]')).not.toBeNull();
    expect($('[data-weekly-home]')).toBeNull();
  });

  it('with no hub id from the box, nobody is the hub: a contact named like it counts as one', async () => {
    hubId = null;
    peers = [hub];
    await start();
    await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
    expect($('[data-welcome]')).toBeNull();
  });

  it('the hub opened last is not opened again at start: the first person is', async () => {
    localStorage.setItem('bitsov.lastTrack', JSON.stringify({ node: SAMPLE_OWN_ID, kind: 'peer', id: HUB }));
    peers = [hub, peer(ANNA)];
    await start();
    await vi.waitFor(() => expect($(`[data-track="peer:${ANNA}"]`)?.getAttribute('aria-current')).toBe('true'));
    expect($(`[data-track="peer:${HUB}"]`)!.getAttribute('aria-current')).toBe('false');
    // Alone in the list, the hub opened last leaves the first screen as it is.
    dispose!(); mount.remove();
    localStorage.setItem('bitsov.lastTrack', JSON.stringify({ node: SAMPLE_OWN_ID, kind: 'peer', id: HUB }));
    peers = [hub];
    await start();
    await vi.waitFor(() => expect($('[data-welcome]')).not.toBeNull());
    await settle();
    expect($('[data-welcome]')).not.toBeNull();
  });

  it('the hub opened last, with the box\'s overview coming after the list: left again for the first person', async () => {
    let answer!: () => void;
    overviewGate = new Promise<void>((r) => { answer = r; });
    localStorage.setItem('bitsov.lastTrack', JSON.stringify({ node: SAMPLE_OWN_ID, kind: 'peer', id: HUB }));
    peers = [hub, peer(ANNA)];
    await start();
    // Before the overview nobody is known to be the hub: where the owner left off opens.
    await vi.waitFor(() => expect($(`[data-track="peer:${HUB}"]`)?.getAttribute('aria-current')).toBe('true'));
    answer();
    await vi.waitFor(() => expect($(`[data-track="peer:${ANNA}"]`)!.getAttribute('aria-current')).toBe('true'));
    expect($(`[data-track="peer:${HUB}"]`)!.getAttribute('aria-current')).toBe('false');
  });

  it.each([['en', 'Starter hub'], ['da', 'Startboks']] as const)('the hub\'s row is named in the owner\'s language, never by its label (%s)', async (lang, name) => {
    setLanguagePref(lang);
    peers = [peer(HUB, 'Some label'), peer(ANNA)];
    await start();
    await vi.waitFor(() => expect($(`[data-track="peer:${HUB}"]`)?.textContent).toContain(name));
    expect($(`[data-track="peer:${HUB}"]`)!.textContent).not.toContain('Some label');
  });

  it('an owner whose box has an address never meets Tailscale, from the first screen on', async () => {
    const source = await start();
    await press('[data-welcome-meet="paste"]');
    await paste(addRequest(BO, 'Bo'));
    await vi.waitFor(() => expect($('[data-invite-own-confirm]')).not.toBeNull());
    expect(source.inviteOwnAsk).toHaveBeenCalledWith(expect.objectContaining({ addr: PUBLIC }));
    expect(source.tailscaleState).not.toHaveBeenCalled();
    expect(mount.textContent).not.toContain('Tailscale');
  });
});

describe('the amount for the week', () => {
  it('is not asked for before there is anyone to write to, and a hub is nobody', async () => {
    peers = [hub];
    await start();
    await vi.waitFor(() => expect($('[data-welcome]')).not.toBeNull());
    await settle();
    expect($('[data-weekly-home]')).toBeNull();
  });
  it('is asked for once there is a contact', async () => {
    peers = [hub, peer(ANNA)];
    await start();
    await vi.waitFor(() => expect($('[data-weekly-home]')).not.toBeNull());
  });
  it('or an invitation on its way; one that ran out does not count', async () => {
    rememberInvite(SAMPLE_OWN_ID, BO, 'Bo', Date.now() - 1000);
    await start();
    await vi.waitFor(() => expect($('[data-welcome]')).not.toBeNull());
    await settle();
    expect($('[data-weekly-home]')).toBeNull();
    dispose!(); mount.remove();
    rememberInvite(SAMPLE_OWN_ID, BO, 'Bo', Date.now() + 3_600_000);
    await start();
    await vi.waitFor(() => expect($('[data-weekly-home]')).not.toBeNull());
  });
  it('approved where the first friend is met, it is never asked for on the home page', async () => {
    await accepted();
    await vi.waitFor(() => expect($('[data-redeemed-approve] [data-weekly-ask]')).not.toBeNull(), { timeout: 4000 });
    expect(mount.querySelectorAll('[data-weekly-ask]')).toHaveLength(1);
  });
});

async function accepted() {
  const source = await start();
  await press('[data-welcome-meet="paste"]');
  await paste(inviteText('bitsov://invite/tok', ANNA, 'Anna'));
  await press('[data-invite-own-approve]');
  await vi.waitFor(() => expect($('[data-redeemed]')).not.toBeNull());
  return source;
}
