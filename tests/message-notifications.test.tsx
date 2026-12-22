import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMessageNotifications, NotificationSettings, PHONE_SOUND } from '../src/control/messageNotifications';
import { setLanguagePref } from '../src/i18n';
import { reloadMutedPeople, setPersonMuted } from '../src/control/mutedPeople';
const native = vi.hoisted(() => ({ isFocused: vi.fn(), isPermissionGranted: vi.fn(), requestPermission: vi.fn(), sendNotification: vi.fn(), onAction: vi.fn(), registerActionTypes: vi.fn(), show: vi.fn(), unminimize: vi.fn(), setFocus: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => {
  const api = await original<typeof import('@tauri-apps/api/core')>();
  return { ...api, invoke: (command: string, args: { options: unknown }) => command === 'plugin:notification|notify' ? native.sendNotification(args.options) : api.invoke(command, args) };
});
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => native }));
vi.mock('@tauri-apps/plugin-notification', () => native);
let dispose: (() => void) | undefined;
let mount: HTMLElement;
beforeEach(() => { vi.resetAllMocks(); localStorage.setItem('bitsov.notifications.enabled', 'true'); localStorage.setItem('bitsov.notifications.asked', 'true'); native.isFocused.mockResolvedValue(false); native.isPermissionGranted.mockResolvedValue(true); native.requestPermission.mockResolvedValue('granted'); native.onAction.mockResolvedValue({ unregister: vi.fn() }); });
afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('en'); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const message = { id: 'm', kind: 0, sender: 'peer', recipient: 'me', timestamp: 1, plaintext: 'SECRET content', payment_amount_msat: 2000 };
it.each(['en', 'da'] as const)('notifies once in %s with name only and the system sound', async lang => {
  setLanguagePref(lang);
  const n = createMessageNotifications();
  n.message(message, 'me', 'Robin'); n.message(message, 'me', 'Robin');
  await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov', body: lang === 'en' ? 'Robin sent you a message' : 'Robin har sendt dig en besked', sound: 'NSUserNotificationDefaultSoundName' });
  expect(JSON.stringify(native.sendNotification.mock.calls)).not.toContain('SECRET');
  n.dispose();
});
it('notifies an incoming call once, independently of messages', async () => {
  const n = createMessageNotifications(); n.call('call-1', 'Robin'); n.call('call-1', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov', body: 'Robin is calling\nDeclining is free.', sound: 'NSUserNotificationDefaultSoundName' }); n.dispose();
});
it('suppresses outgoing, unpaid and call-signal messages, focused arrivals, muted arrivals and replays', async () => {
  const n = createMessageNotifications();
  n.message({ ...message, sender: 'me' }, 'me', 'Me');
  n.message({ ...message, payment_amount_msat: 0 }, 'me', 'Robin');
  n.message({ ...message, kind: 400 }, 'me', 'Robin');
  native.isFocused.mockResolvedValue(true); n.message(message, 'me', 'Robin'); await flush();
  native.isFocused.mockResolvedValue(false); n.message(message, 'me', 'Robin');
  n.setMuted(true); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  const next = createMessageNotifications(); expect(next.muted()).toBe(true); next.dispose(); n.dispose();
});
it('rechecks focus and mute after native awaits and suppresses work after disposal', async () => {
  const n = createMessageNotifications();
  native.isFocused.mockResolvedValueOnce(false).mockResolvedValue(true); n.call('a', 'Robin'); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  native.isFocused.mockResolvedValue(false); n.call('b', 'Robin'); n.dispose(); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
});
it.each(['en', 'da'] as const)('explains permission in %s and requests it only on a tap, once across remounts', async lang => {
  setLanguagePref(lang); localStorage.removeItem('bitsov.notifications.asked'); localStorage.removeItem('bitsov.notifications.enabled'); native.isPermissionGranted.mockResolvedValue(false); native.requestPermission.mockResolvedValue('denied');
  const n = createMessageNotifications();
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <NotificationSettings notifications={n} />, mount);
  await n.checkPermission();
  expect(mount.textContent).toContain(lang === 'en' ? 'without showing message content' : 'uden at vise beskedens indhold');
  n.message(message, 'me', 'Robin'); await flush(); expect(native.requestPermission).not.toHaveBeenCalled();
  mount.querySelector<HTMLButtonElement>('[data-notification-enable]')!.click(); await flush();
  expect(native.requestPermission).toHaveBeenCalledOnce();
  expect(mount.textContent).toContain(lang === 'en' ? 'System Settings' : 'Systemindstillinger');
  const next = createMessageNotifications(); await next.request(); expect(native.requestPermission).toHaveBeenCalledOnce();
  expect(native.sendNotification).not.toHaveBeenCalled(); next.dispose(); n.dispose();
});
it('reports native failures visibly', async () => {
  const n = createMessageNotifications(); native.isPermissionGranted.mockRejectedValue(new Error('native failed'));
  await n.checkPermission(); expect(n.permission()).toBe('error'); n.dispose();
});

it('wires live paid messages and validated incoming calls through the real shell, never history', async () => {
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.stubGlobal('isTauri', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const source = sampleSource({ firstLiveMs: 1e9 });
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, mount);
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  expect(native.sendNotification).not.toHaveBeenCalled();
  const incoming = { ...message, sender: 'a'.repeat(64), recipient: SAMPLE_OWN_ID, timestamp: Date.now() };
  live({ type: 'message', message: incoming, room_id: null }); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(1);
  live({ type: 'message', message: { ...incoming, id: 'offer', kind: 400, plaintext: JSON.stringify({ v: 1, call_id: 'a'.repeat(32), media: 'audio', sdp: 'private-sdp' }) }, room_id: null });
  // The call banner waits a moment for the figure its card shows.
  await vi.waitFor(() => expect(native.sendNotification).toHaveBeenCalledTimes(2), { timeout: 3000 });
  expect(native.sendNotification.mock.calls[1][0].body).toMatch(/^.+ is calling\n/);
  expect(JSON.stringify(native.sendNotification.mock.calls)).not.toMatch(/SECRET|private-sdp/);
});

// "Ring ikke" is what quiets a call; the mute is about messages (UX-RT 467).
it.each(['do-not-ring', 'dispose', 'hangup'] as const)('suppresses a call when %s happens during the final focus check', async action => {
  let finish!: (focused: boolean) => void;
  let incoming = true;
  let quiet = false;
  native.isFocused.mockResolvedValueOnce(false).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const n = createMessageNotifications({ callsQuiet: () => quiet }); n.call('c', 'Robin', () => incoming); await flush();
  if (action === 'do-not-ring') quiet = true;
  if (action === 'dispose') n.dispose();
  if (action === 'hangup') incoming = false;
  finish(false); await flush(); expect(native.sendNotification).not.toHaveBeenCalled(); n.dispose();
});
it('shows the explanation even when the desktop plugin reports permission granted before opt-in', async () => {
  localStorage.clear(); const n = createMessageNotifications(); await n.checkPermission();
  expect(n.permission()).toBe('prompt'); n.message(message, 'me', 'Robin'); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled(); await n.request();
  expect(native.requestPermission).toHaveBeenCalledOnce(); expect(n.permission()).toBe('granted'); n.dispose();
});

it('reports a native notification delivery error instead of losing a rejected promise', async () => {
  native.sendNotification.mockRejectedValue(new Error('native failed'));
  const n = createMessageNotifications(); n.message(message, 'me', 'Robin'); await flush();
  expect(n.permission()).toBe('error');
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <NotificationSettings notifications={n} offer />, mount);
  expect(mount.querySelector('[role="status"]')?.textContent).toContain('could not be checked or sent');
  n.dispose();
});
it('attributes a meeting to its actual inviting peer even when an ignored signal arrives in the same turn', async () => {
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  const { setPetname } = await import('../src/control/petnames');
  vi.stubGlobal('__TAURI_INTERNALS__', {}); vi.stubGlobal('isTauri', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const source = sampleSource({ firstLiveMs: 1e9 });
  const sender = 'b'.repeat(64); setPetname(sender, 'Actual caller');
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, mount);
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  live({ type: 'message', room_id: null, message: { ...message, id: 'ignored', sender: 'a'.repeat(64), recipient: SAMPLE_OWN_ID, kind: 400, plaintext: '{}' } });
  live({ type: 'message', room_id: null, message: { ...message, id: 'meeting-offer', sender, recipient: SAMPLE_OWN_ID, kind: 400,
    plaintext: JSON.stringify({ v: 1, call_id: 'a'.repeat(32), media: 'audio', sdp: 'private-sdp', meeting: { id: 'b'.repeat(32), roster: ['a'.repeat(64), sender, SAMPLE_OWN_ID] } }) } });
  await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov', body: 'Actual caller is calling\nDeclining is free.', sound: 'NSUserNotificationDefaultSoundName' });
});

it.each(['denied', 'error'] as const)('recovers a %s permission request through Settings without asking the OS twice', async outcome => {
  localStorage.clear(); const n = createMessageNotifications();
  if (outcome === 'error') native.requestPermission.mockRejectedValueOnce(new Error('offline'));
  else native.requestPermission.mockResolvedValueOnce('denied');
  await n.request(); expect(n.permission()).toBe(outcome === 'error' ? 'error' : 'denied');
  native.isPermissionGranted.mockResolvedValue(true); await n.checkPermission();
  expect(n.permission()).toBe('granted');
  n.message(message, 'me', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledOnce(); expect(native.requestPermission).toHaveBeenCalledOnce(); n.dispose();
});

it.each(['en', 'da'] as const)('opens the incoming card from a background call banner in %s', async lang => {
  setLanguagePref(lang);
  const open = vi.fn();
  const n = createMessageNotifications();
  n.call('incoming', 'Robin', () => true, open); await flush();
  const payload = native.sendNotification.mock.calls[0][0];
  expect(payload.body).toBe(lang === 'da' ? 'Robin ringer\nAfvis er gratis.' : 'Robin is calling\nDeclining is free.');
  expect(payload.sound).toBe('NSUserNotificationDefaultSoundName');
  expect(payload.actionTypeId).toBe('bitsov-incoming-call');
  const action = native.onAction.mock.calls[0][0];
  action({ actionId: 'tap', notification: { id: payload.id } }); await flush();
  expect(native.show).toHaveBeenCalledOnce(); expect(native.unminimize).toHaveBeenCalledOnce();
  expect(native.setFocus).toHaveBeenCalledOnce(); expect(open).toHaveBeenCalledOnce();
  n.dispose();
});
it('never opens a stale call banner and does not alert a focused call', async () => {
  const open = vi.fn(); let incoming = true;
  const n = createMessageNotifications();
  native.isFocused.mockResolvedValue(true); n.call('focused', 'Robin', () => incoming, open); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  native.isFocused.mockResolvedValue(false); n.call('background', 'Robin', () => incoming, open); await flush();
  incoming = false;
  native.onAction.mock.calls[0][0]({ actionId: 'tap', notification: { id: native.sendNotification.mock.calls[0][0].id } }); await flush();
  expect(open).not.toHaveBeenCalled(); expect(native.show).not.toHaveBeenCalled(); n.dispose();
});

it('a Mac offers notification permission at first run and with a call, never without a tap', async () => {
  localStorage.clear();
  native.isFocused.mockResolvedValue(true);
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  vi.stubGlobal('__TAURI_INTERNALS__', {}); vi.stubGlobal('isTauri', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const source = sampleSource({ firstLiveMs: 1e9 });
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, mount);
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  await vi.waitFor(() => expect(mount.querySelector('[data-notification-enable]')).not.toBeNull());
  expect(native.requestPermission).not.toHaveBeenCalled();
  live({ type: 'message', room_id: null, message: { ...message, id: 'offer', sender: 'a'.repeat(64), recipient: SAMPLE_OWN_ID, kind: 400,
    plaintext: JSON.stringify({ v: 1, call_id: 'a'.repeat(32), media: 'audio', sdp: 'offer' }) } });
  await flush();
  expect(native.requestPermission).not.toHaveBeenCalled();
  mount.querySelector<HTMLButtonElement>('[data-notification-enable]')!.click(); await flush();
  expect(native.requestPermission).toHaveBeenCalledOnce();
  expect(native.sendNotification).not.toHaveBeenCalled();
});

const windowsUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
const linuxUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const generic = { en: 'You have a new message', da: 'Du har en ny besked' } as const;
const osLang = ([['Windows', windowsUa, 'Default'], ['Linux', linuxUa, 'message-new-instant']] as const).flatMap(([os, ua, sound]) => (['en', 'da'] as const).map(lang => [os, lang, ua, sound] as const));
it.each(osLang)('notifies ordinary messages on %s with a generic %s line and its default sound, never calls or actions', async (_os, lang, ua, sound) => {
  setLanguagePref(lang);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  const n = createMessageNotifications();
  expect(n.calls).toBe(false);
  n.message(message, 'me', 'Robin'); n.message(message, 'me', 'Robin');
  n.call('call-1', 'Robin'); n.call('call-2', 'Robin', () => true, vi.fn()); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov', body: generic[lang], sound });
  expect(native.registerActionTypes).not.toHaveBeenCalled(); expect(native.onAction).not.toHaveBeenCalled();
  // Neither the sender's name nor any part of the message reaches the title or body.
  const shown = native.sendNotification.mock.calls.map(([o]) => `${o.title}\n${o.body}`).join('\n');
  for (const leak of ['Robin', 'SECRET', 'content', message.sender]) expect(shown).not.toContain(leak);
  n.setMuted(true); n.message({ ...message, id: 'm2' }, 'me', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledOnce(); n.dispose();
});

it.each([['Windows', windowsUa], ['Linux', linuxUa]] as const)('wires live paid messages through the real shell on %s without call alerts or a call-time offer', async (_os, ua) => {
  localStorage.removeItem('bitsov.notifications.muted');
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  vi.stubGlobal('__TAURI_INTERNALS__', {}); vi.stubGlobal('isTauri', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  const source = sampleSource({ firstLiveMs: 1e9 });
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, mount);
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  const incoming = { ...message, sender: 'a'.repeat(64), recipient: SAMPLE_OWN_ID, timestamp: Date.now() };
  live({ type: 'message', message: incoming, room_id: null }); await flush();
  expect(native.sendNotification).toHaveBeenCalledOnce();
  expect(native.sendNotification.mock.calls[0][0]).toEqual({ title: 'BitSov', body: 'You have a new message', sound: expect.any(String) });
  expect(JSON.stringify(native.sendNotification.mock.calls)).not.toContain(incoming.plaintext);
  localStorage.removeItem('bitsov.notifications.asked'); localStorage.removeItem('bitsov.notifications.enabled');
  live({ type: 'message', message: { ...incoming, id: 'offer', kind: 400, plaintext: JSON.stringify({ v: 1, call_id: 'a'.repeat(32), media: 'audio', sdp: 'private-sdp' }) }, room_id: null });
  await flush();
  expect(native.sendNotification).toHaveBeenCalledOnce();
  expect(mount.querySelector('[data-notification-enable]')).toBeNull();
  expect(native.registerActionTypes).not.toHaveBeenCalled(); expect(native.onAction).not.toHaveBeenCalled();
  expect(native.requestPermission).not.toHaveBeenCalled();
});

// A true answer is pinned on the call engine (control-calls: never missed, however it ends).
it.each(['ring out', 'decline'] as const)('a Mac through the real shell: a call that rang out names its caller once; one declined says nothing (%s)', async (end) => {
  localStorage.removeItem('bitsov.notifications.muted');
  const { ControlCenter } = await import('../src/control/Shell');
  const { RING_MS } = await import('../src/control/call');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  vi.stubGlobal('__TAURI_INTERNALS__', {}); vi.stubGlobal('isTauri', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const source = sampleSource({ firstLiveMs: 1e9 });
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, mount);
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  if (end === 'ring out') vi.useFakeTimers();
  live({ type: 'message', room_id: null, message: { ...message, id: 'offer', kind: 400, sender: 'a'.repeat(64), recipient: SAMPLE_OWN_ID, timestamp: Date.now(),
    plaintext: JSON.stringify({ v: 1, call_id: 'b'.repeat(32), media: 'audio', sdp: 'private-sdp' }) } });
  await flush();
  const bodies = () => native.sendNotification.mock.calls.map(([o]) => o.body as string);
  // The call banner waits a moment for the figure its card shows.
  if (end === 'ring out') await vi.advanceTimersByTimeAsync(2_000);
  else await vi.waitFor(() => expect(bodies()).toHaveLength(1), { timeout: 3000 });
  expect(bodies()).toHaveLength(1);
  const ring = bodies()[0];
  const caller = ring.split('\n')[0].replace(/ is calling$/, '');
  expect(caller).not.toBe(ring.split('\n')[0]);
  if (end === 'ring out') {
    await vi.advanceTimersByTimeAsync(RING_MS + 1);
    vi.useRealTimers();
    await vi.waitFor(() => expect(bodies()).toEqual([ring, `You missed a call from ${caller}`]));
    expect(JSON.stringify(native.sendNotification.mock.calls)).not.toContain('private-sdp');
    return;
  }
  const button = '[data-call-decline]';
  await vi.waitFor(() => expect(mount.querySelector<HTMLButtonElement>(button)?.disabled).toBe(false));
  mount.querySelector<HTMLButtonElement>(button)!.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-call-panel="incoming"]')).toBeNull());
  await flush();
  expect(bodies()).toEqual([ring]);
});

it.each(['en', 'da'] as const)('on a phone (%s), a message notification is generic: no name, text or amount', async lang => {
  setLanguagePref(lang);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const n = createMessageNotifications({ mobile: true });
  n.message(message, 'me', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov', body: lang === 'en' ? 'You have a new message' : 'Du har en ny besked' });
  const sent = JSON.stringify(native.sendNotification.mock.calls);
  for (const hidden of ['Robin', 'SECRET', 'peer', '2000', 'sat']) expect(sent).not.toContain(hidden);
  // Phones never use the desktop window focus API or call action types.
  expect(native.isFocused).not.toHaveBeenCalled();
  expect(native.registerActionTypes).not.toHaveBeenCalled();
  n.dispose();
});

it('on a phone, nothing is shown while the app is in the foreground', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const n = createMessageNotifications({ mobile: true });
  n.message(message, 'me', 'Robin'); n.missedCall('peer:c1'); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  n.dispose();
});

it.each(['en', 'da'] as const)('on a phone (%s), a call about to end for leaving the app is said once per countdown, without a name', async lang => {
  setLanguagePref(lang);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const n = createMessageNotifications({ mobile: true });
  n.callStopping('peer:c1:1000'); n.callStopping('peer:c1:1000'); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov',
    body: lang === 'en' ? 'Your call is about to end. Open BitSov to keep it.' : 'Dit opkald er ved at slutte. Åbn BitSov for at fortsætte.' });
  // No number of seconds: it would be less by the time it is read.
  expect(JSON.stringify(native.sendNotification.mock.calls)).not.toMatch(/\d/);
  // Leaving again later in the same call is a new countdown, so it is said again.
  n.callStopping('peer:c1:9000'); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(2);
  n.dispose();
});

it.each(['the call ended', 'the countdown ran out'] as const)('on a phone, when %s while the permission answer was awaited, nothing is sent', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  // The phone takes its time to answer about permission.
  let answer!: (granted: boolean) => void;
  native.isPermissionGranted.mockReturnValue(new Promise<boolean>(resolve => { answer = resolve; }));
  const n = createMessageNotifications({ mobile: true });
  let live = true;
  n.callStopping('peer:c1:1000', () => live);
  await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  // Meanwhile the call ends, or its countdown runs out. Then permission is answered: yes.
  live = false;
  answer(true); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  // Not said late either: the same countdown is never raised twice.
  live = true; n.callStopping('peer:c1:1000', () => live); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  n.dispose();
});

it('on a phone, a countdown still running after the permission answer is said', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  let answer!: (granted: boolean) => void;
  native.isPermissionGranted.mockReturnValue(new Promise<boolean>(resolve => { answer = resolve; }));
  const n = createMessageNotifications({ mobile: true });
  n.callStopping('peer:c1:1000', () => true);
  await flush(); answer(true); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(1);
  n.dispose();
});

it('the leaving-the-app alert is for phones only, and never shows while the app is in view', async () => {
  const mac = createMessageNotifications();
  mac.callStopping('peer:c1:1000'); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  mac.dispose();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const phone = createMessageNotifications({ mobile: true });
  phone.callStopping('peer:c2:1000'); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  phone.dispose();
});

it('on a phone, one contact gets at most one message notification per 30 s', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  let clock = 1_000_000;
  const n = createMessageNotifications({ mobile: true, now: () => clock });
  n.message({ ...message, id: 'a' }, 'me', 'Robin');
  clock += 10_000; n.message({ ...message, id: 'b' }, 'me', 'Robin');
  n.message({ ...message, id: 'c', sender: 'other' }, 'me', 'Kim');
  clock += 25_000; n.message({ ...message, id: 'd' }, 'me', 'Robin');
  await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(3); // a, c (another contact), d (after 35 s)
  n.dispose();
});

it.each([
  ['the app was in view', (inView: () => void) => { inView(); }],
  ['there was no permission', (_inView: () => void) => { native.isPermissionGranted.mockResolvedValueOnce(false); }],
  ['the system refused it', (_inView: () => void) => { native.sendNotification.mockRejectedValueOnce(new Error('refused')); }],
])('on a phone, an alert that was not shown (%s) does not hold back the next one', async (_why, suppress) => {
  let visibility: DocumentVisibilityState = 'hidden';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  let clock = 1_000_000;
  const n = createMessageNotifications({ mobile: true, now: () => clock });
  suppress(() => { visibility = 'visible'; });
  n.message({ ...message, id: 'a' }, 'me', 'Robin'); await flush();
  visibility = 'hidden';
  const shownBefore = native.sendNotification.mock.calls.filter(([o]) => o).length;
  clock += 5_000; n.message({ ...message, id: 'b' }, 'me', 'Robin'); await flush();
  expect(native.sendNotification.mock.calls.length - shownBefore).toBe(1);
  expect(native.sendNotification).toHaveBeenLastCalledWith({ title: 'BitSov', body: 'You have a new message' });
  // That one was shown: the next within 30 s is held back.
  clock += 5_000; n.message({ ...message, id: 'c' }, 'me', 'Robin'); await flush();
  expect(native.sendNotification.mock.calls.length - shownBefore).toBe(1);
  n.dispose();
});

it('on a phone, at most 10 alerts show in any minute, missed calls included', async () => {
  let visibility: DocumentVisibilityState = 'hidden';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  let clock = 1_000_000;
  const n = createMessageNotifications({ mobile: true, now: () => clock });
  // Alerts that never showed do not use the minute's room.
  visibility = 'visible';
  for (let i = 0; i < 5; i++) n.message({ ...message, id: `seen-${i}`, sender: `in-view-${i}` }, 'me', 'Robin');
  await flush();
  visibility = 'hidden';
  expect(native.sendNotification).not.toHaveBeenCalled();
  // Twelve contacts and two missed calls within the same minute: ten are shown.
  for (let i = 0; i < 12; i++) { n.message({ ...message, id: `m-${i}`, sender: `peer-${i}` }, 'me', 'Robin'); clock += 1_000; }
  n.missedCall('peer:c1'); n.missedCall('peer:c2');
  await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(10);
  // A minute after the first shown alert, one more fits.
  clock = 1_000_000 + 60_000;
  n.missedCall('peer:c3'); n.message({ ...message, id: 'late', sender: 'peer-late' }, 'me', 'Robin');
  await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(11);
  expect(native.sendNotification).toHaveBeenLastCalledWith({ title: 'BitSov', body: 'You missed a call' });
  n.dispose();
});

it('on a phone, an alert the system refused gives its slot back', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  let clock = 1_000_000;
  const n = createMessageNotifications({ mobile: true, now: () => clock });
  native.sendNotification.mockRejectedValueOnce(new Error('refused'));
  for (let i = 0; i < 11; i++) { n.message({ ...message, id: `m-${i}`, sender: `peer-${i}` }, 'me', 'Robin'); clock += 100; await flush(); }
  // One refused, ten shown: the refused one did not count.
  expect(native.sendNotification).toHaveBeenCalledTimes(11);
  n.message({ ...message, id: 'm-over', sender: 'peer-over' }, 'me', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(11);
  n.dispose();
});

it.each(['en', 'da'] as const)('on an iPhone (%s), alerts name the bundled sound through the plugin; on Android they name none', async lang => {
  setLanguagePref(lang);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const iphone = createMessageNotifications({ mobile: true, ios: true });
  iphone.message(message, 'me', 'Robin'); iphone.missedCall('peer:c1'); await flush();
  expect(native.sendNotification).toHaveBeenNthCalledWith(1, { title: 'BitSov', body: lang === 'en' ? 'You have a new message' : 'Du har en ny besked', sound: 'bitsov-alert.caf' });
  expect(native.sendNotification).toHaveBeenNthCalledWith(2, { title: 'BitSov', body: lang === 'en' ? 'You missed a call' : 'Du har et ubesvaret opkald', sound: 'bitsov-alert.caf' });
  iphone.dispose();
  native.sendNotification.mockClear();
  const android = createMessageNotifications({ mobile: true, ios: false });
  android.message({ ...message, id: 'a2' }, 'me', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov', body: lang === 'en' ? 'You have a new message' : 'Du har en ny besked' });
  android.dispose();
});

it('the iPhone sound name matches the file the host installs', () => {
  const rust = readFileSync(join(__dirname, '../src-tauri/src/alert_sound.rs'), 'utf8');
  expect(rust).toContain(`pub const FILE_NAME: &str = "${PHONE_SOUND}";`);
  expect(existsSync(join(__dirname, '../src-tauri/resources/sounds', PHONE_SOUND))).toBe(true);
});

it('a missed call is said once on a phone, without a name', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const phone = createMessageNotifications({ mobile: true });
  phone.missedCall('peer:c1', 'Robin'); phone.missedCall('peer:c1', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov', body: 'You missed a call' });
  phone.dispose();
});

it.each(['en', 'da'] as const)('%s: a Mac names who called, once, with no call action and never a ring', async lang => {
  setLanguagePref(lang);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const mac = createMessageNotifications();
  expect(mac.calls).toBe(true);
  mac.missedCall('peer:c2', 'Robin\u202e'); mac.missedCall('peer:c2', 'Robin'); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith({ title: 'BitSov',
    body: lang === 'en' ? 'You missed a call from Robin' : 'Du har et ubesvaret opkald fra Robin', sound: 'NSUserNotificationDefaultSoundName' });
  // A plain alert: no "Open call" action, and no listener that could answer or place a call.
  expect(native.registerActionTypes).not.toHaveBeenCalled(); expect(native.onAction).not.toHaveBeenCalled();
  // Its own line: the ringing alert for the same call does not stand in for it, nor the other way round.
  mac.call('peer:c3', 'Sam'); mac.missedCall('peer:c3', 'Sam'); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(3);
  // No name read: still says a call was missed.
  mac.missedCall('peer:c4'); await flush();
  expect(native.sendNotification).toHaveBeenLastCalledWith(expect.objectContaining({ body: lang === 'en' ? 'You missed a call from Someone' : expect.stringContaining('ubesvaret opkald fra') }));
  mac.dispose();
});

it('a Mac in front, or with "Ring ikke" on, says nothing about a missed call; the chat bubble is enough', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  let quiet = false;
  const mac = createMessageNotifications({ callsQuiet: () => quiet });
  native.isFocused.mockResolvedValue(true); mac.missedCall('peer:f1', 'Robin'); await flush();
  native.isFocused.mockResolvedValue(false); quiet = true; mac.missedCall('peer:f2', 'Robin'); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  mac.dispose();
});

it.each([['Windows', windowsUa], ['Linux', linuxUa]] as const)('%s: a missed call shows no alert, as with calls', async (_os, ua) => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  const n = createMessageNotifications();
  n.missedCall('peer:w1', 'Robin'); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  n.dispose();
});

it('phones offer permission only after the first real incoming message, never at launch, and remember it', async () => {
  localStorage.removeItem('bitsov.notifications.asked'); localStorage.removeItem('bitsov.notifications.enabled');
  localStorage.removeItem('bitsov.notifications.heard'); localStorage.removeItem('bitsov.notifications.deferred');
  native.isPermissionGranted.mockResolvedValue(false);
  const n = createMessageNotifications({ mobile: true, ios: true });
  await n.checkPermission();
  expect(n.permission()).toBe('prompt');
  expect(n.offerOnPhone()).toBe(false);
  // Own, unpaid and call-signal messages are not a reason to ask.
  n.message({ ...message, sender: 'me' }, 'me', 'Me');
  n.message({ ...message, payment_amount_msat: 0 }, 'me', 'Robin');
  n.message({ ...message, kind: 400 }, 'me', 'Robin');
  expect(n.offerOnPhone()).toBe(false);
  n.message(message, 'me', 'Robin'); await flush();
  expect(n.offerOnPhone()).toBe(true);
  // Arrival never prompts by itself; the visible offer owns the tap.
  expect(native.requestPermission).not.toHaveBeenCalled();
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <NotificationSettings notifications={n} offer />, mount);
  expect(mount.querySelector('[data-notification-enable]')).not.toBeNull();
  const later = createMessageNotifications({ mobile: true });
  await later.checkPermission();
  expect(later.offerOnPhone()).toBe(true);
  later.defer();
  expect(later.offerOnPhone()).toBe(false);
  // Desktop is unchanged: no offer from messages.
  const desk = createMessageNotifications();
  await desk.checkPermission();
  desk.message({ ...message, id: 'm2' }, 'me', 'Robin');
  expect(desk.offerOnPhone()).toBe(false);
  desk.dispose(); later.dispose(); n.dispose();
});

// UX-RT 191 Mute (D7): a muted person's messages raise no notification; their calls still ring;
// other people are unaffected; it lasts across a restart and is undone by Unmute.
it('a muted person: no notification for their messages, their call still rings, others still notify', async () => {
  try {
    setPersonMuted('PEER', true);
    reloadMutedPeople();
    const n = createMessageNotifications();
    n.message(message, 'me', 'Robin');
    await flush();
    expect(native.sendNotification).not.toHaveBeenCalled();
    n.message({ ...message, id: 'm2', sender: 'other' }, 'me', 'Sam');
    await flush();
    expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: 'Sam sent you a message' }));
    // Every notified message is a paid one, so muting silences those too; a group or room message
    // (kind 200) from them is silent as well. The body never carries an amount (pinned above).
    n.message({ ...message, id: 'm-room', kind: 200 }, 'me', 'Robin');
    await flush();
    expect(native.sendNotification).toHaveBeenCalledTimes(1);
    n.call('call-m', 'Robin');
    await flush();
    expect(native.sendNotification).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Robin is calling\nDeclining is free.' }));
    n.dispose();
    setPersonMuted('peer', false);
    const again = createMessageNotifications();
    again.message({ ...message, id: 'm3' }, 'me', 'Robin');
    await flush();
    expect(native.sendNotification).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Robin sent you a message' }));
    again.dispose();
  } finally { setPersonMuted('peer', false); }
});

// D7, 15 Dec: a contact's self-chosen name travels quoted and marked into every notification.
it.each([
  ['en', '“gbox1” · named by themselves sent you a message', '“gbox1” · named by themselves'],
  ['da', '“gbox1” · selvvalgt navn har sendt dig en besked', '“gbox1” · selvvalgt navn'],
] as const)('a self-named contact is quoted and marked in message and call notifications (%s)', async (lang, body, marked) => {
  const { peerName } = await import('../src/control/state');
  const { callNotifyName } = await import('../src/control/Shell');
  const { resetSelfNamesForTests, setSelfNames } = await import('../src/control/selfName');
  const { resetContactsForTests } = await import('../src/control/petnames');
  resetContactsForTests();
  setLanguagePref(lang);
  const id = 'b'.repeat(64);
  setSelfNames([{ node_id: id, label: 'gbox1' }]);
  const n = createMessageNotifications();
  n.message({ ...message, id: `m-${lang}`, sender: id }, 'me', peerName({ node_id: id, addr: null, label: 'gbox1', connected: true, fingerprint: null }, id));
  n.call(`call-${lang}`, callNotifyName(id));
  await flush();
  const bodies = native.sendNotification.mock.calls.map((c) => (c[0] as { body: string }).body);
  expect(bodies).toContain(body);
  expect(bodies.some((b) => b.startsWith(marked))).toBe(true);
  expect(bodies.join(' ')).not.toMatch(/(^|\s)gbox1(\s|$)/);
  n.dispose();
  resetSelfNamesForTests();
});

it('the "ends soon" alert counts as given only when it was sent: in front at 1:59 and away at 1:30 is one banner; in front all along is none', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const mac = createMessageNotifications();
  // In front at 1:59: no banner, and nothing is spent.
  native.isFocused.mockResolvedValue(true);
  mac.callEndsSoon('c7:20', 'Kim', () => true, vi.fn()); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  // Away at 1:30: the one banner of this held time; later updates of it add none.
  native.isFocused.mockResolvedValue(false);
  mac.callEndsSoon('c7:20', 'Kim', () => true, vi.fn()); await flush();
  mac.callEndsSoon('c7:20', 'Kim', () => true, vi.fn()); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(1);
  // In front all along: none.
  native.isFocused.mockResolvedValue(true);
  for (let i = 0; i < 3; i++) { mac.callEndsSoon('c8:20', 'Kim', () => true, vi.fn()); await flush(); }
  expect(native.sendNotification).toHaveBeenCalledTimes(1);
  mac.dispose();
  vi.unstubAllGlobals();
});

it('the "ends soon" alert is about the call in progress: muting messages does not silence it', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const mac = createMessageNotifications();
  mac.setMuted(true); await flush();
  mac.callEndsSoon('c9:20', 'Kim', () => true, vi.fn()); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(1);
  mac.dispose();
  localStorage.removeItem('bitsov.notifications.muted');
  vi.unstubAllGlobals();
});

it.each(['en', 'da'] as const)('%s: a Mac says once, two minutes before, that a call ends; never on a phone', async lang => {
  setLanguagePref(lang);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  const mac = createMessageNotifications();
  const open = vi.fn();
  mac.callEndsSoon('c1:20', 'Kim', () => true, open); mac.callEndsSoon('c1:20', 'Kim', () => true, open); await flush();
  expect(native.sendNotification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'BitSov',
    body: lang === 'en' ? 'Your call with Kim ends in 2 minutes.' : 'Dit opkald med Kim slutter om 2 minutter.', sound: 'NSUserNotificationDefaultSoundName' }));
  // The next held time of the same call (after a press to go on) is said again; a call that ended meanwhile is not.
  mac.callEndsSoon('c1:40', 'Kim', () => true, open); mac.callEndsSoon('c2:20', 'Kim', () => false, open); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(2);
  mac.dispose();
  vi.unstubAllGlobals();
  const phone = createMessageNotifications({ mobile: true });
  phone.callEndsSoon('c3:20', 'Kim', () => true, open); await flush();
  expect(native.sendNotification).toHaveBeenCalledTimes(2);
  phone.dispose();
});
