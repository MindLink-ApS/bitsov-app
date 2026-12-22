import { createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow, type UserAttentionType } from '@tauri-apps/api/window';
import { isPermissionGranted, requestPermission, onAction, registerActionTypes } from '@tauri-apps/plugin-notification';
import { t } from '../i18n';
import { isMacOS } from '../platform';
import type { Message } from './types';
import { isPersonMuted } from './mutedPeople';

const ASKED = 'bitsov.notifications.asked';
const ENABLED = 'bitsov.notifications.enabled';
const DEFERRED = 'bitsov.notifications.deferred';
const MUTED = 'bitsov.notifications.muted';
/** Phones: a real incoming message has arrived, so the permission offer may show (once). */
const HEARD = 'bitsov.notifications.heard';
const read = (key: string) => { try { return localStorage.getItem(key) === 'true'; } catch { return false; } };
const save = (key: string, value: boolean) => { try { localStorage.setItem(key, String(value)); } catch { /* Session state remains available. */ } };
const notificationsMuted = () => read(MUTED);
let nextCallNotification = 1_000_000;
/**
 * `UserAttentionType.Informational`: the Dock icon bounces once. Never Critical: on macOS it bounces
 * until the app comes to the front, and a null request does not stop it (tao sends nothing for null).
 */
const DOCK_BOUNCE = 2 as UserAttentionType;
/** While a call rings and the window is away, the Dock bounces once this often. */
export const DOCK_BOUNCE_EVERY_MS = 3_000;
/** A ringing call's banner waits at most this long for the figure its card shows. */
export const CALL_PRICE_WAIT_MS = 2_000;
const CALL_PRICE_POLL_MS = 100;

/**
 * The sound iPhone alerts ask for. The notification plugin plays a named sound on iOS only when
 * one is given, and the host writes this file into the app's `Library/Sounds` at startup
 * (`alert_sound.rs`). Android alerts name no sound and get the system default.
 */
export const PHONE_SOUND = 'bitsov-alert.caf';
/** One phone notification per contact at most this often; later ones in the window are dropped. */
export const PHONE_NOTIFY_COOLDOWN_MS = 30_000;
/** At most this many phone notifications in any minute, all contacts and missed calls together. */
export const PHONE_NOTIFY_PER_MINUTE = 10;
const MINUTE_MS = 60_000;

/**
 * Only live arrivals enter here; history reads never produce alerts.
 * `mobile`: a phone's lock screen is public, so every line is generic (no names, text,
 * amounts or ids), alerts fire only while the app is in the background, a contact gets at
 * most one per `PHONE_NOTIFY_COOLDOWN_MS`, no more than `PHONE_NOTIFY_PER_MINUTE` are shown in
 * any minute, and a call that went unanswered says so once. Phones never ask for permission at
 * launch: the offer appears only after the first real incoming message (`offerOnPhone`).
 */
export function createMessageNotifications(options: { mobile?: boolean; ios?: boolean; now?: () => number; callsQuiet?: () => boolean } = {}) {
  const mobile = options.mobile ?? false;
  const ios = mobile && (options.ios ?? false);
  const now = options.now ?? (() => Date.now());
  /**
   * "Ring ikke" (`doNotRing.ts`): no ring banner, no Dock bounce and no missed-call banner while on.
   * The mute below is about messages only, and its words say so: it never touches a call.
   */
  const callsQuiet = () => options.callsQuiet?.() === true;
  // Calls (with their Show call action) and owner approvals stay on the Mac. Windows and
  // Linux get plain message delivery: no action types, listeners or window restoration.
  const calls = !mobile && isMacOS();
  const sound = calls ? 'NSUserNotificationDefaultSoundName'
    : /\bWindows\b/.test(typeof navigator === 'undefined' ? '' : navigator.userAgent) ? 'Default' : 'message-new-instant';
  const [permission, setPermission] = createSignal<'checking' | 'prompt' | 'granted' | 'denied' | 'error'>('checking');
  const [muted, updateMuted] = createSignal(notificationsMuted());
  const [deferred, setDeferred] = createSignal(read(DEFERRED));
  const [heard, setHeard] = createSignal(read(HEARD));
  let asked = read(ASKED);
  let enabled = read(ENABLED);
  let disposed = false;
  let requesting = false;
  const seen = new Set<string>();
  /** "Ends soon" banners really sent (per call and held time), and the ones being asked now. */
  const endsSoonGiven = new Set<string>();
  const endsSoonAsking = new Set<string>();
  let endsSoonTries = 0;
  const lastByContact = new Map<string, number>();
  /** Phones: when each alert of the last minute was shown (or is pending). */
  const shownThisMinute: number[] = [];
  /** Phones: the app is in the foreground when its page is visible. */
  const foreground = () => typeof document !== 'undefined' && document.visibilityState === 'visible';
  /** Mac: banners whose click opens something, by notification id. A message banner answers only a click on itself. */
  const callActions = new Map<number, { current: () => boolean; open: () => void; actions: string[] }>();
  /** Mac: messages from a contact not yet said in a banner, held back by the per-contact cooldown. */
  const heldByContact = new Map<string, number>();
  /** Mac: the calls the Dock is bouncing for, while they ring, and the timer that bounces again. */
  const bouncing = new Map<string, () => boolean>();
  const bounced = new Set<string>();
  let bounceTimer: ReturnType<typeof setInterval> | undefined;
  /** Mac: ringing calls whose banner is waiting for its figure. */
  const pricing = new Set<string>();
  /** What the Dock badge was last set to; unknown at start, so the first call always reaches the system. */
  let badgeShown: number | null = null;
  let listener: ReturnType<typeof onAction> | undefined;
  const listenForCalls = () => listener ??= onAction(event => {
    const call = callActions.get(event.notification?.id ?? -1);
    if (!call || disposed || !call.current() || !call.actions.includes(event.actionId)) return;
    void (async () => {
      const window = getCurrentWindow();
      await window.show();
      await window.unminimize();
      if (disposed || !call.current()) return;
      await window.setFocus();
      if (!disposed && call.current()) call.open();
    })().catch(() => { if (!disposed) setPermission('error'); });
  });
  const checkPermission = async () => {
    try {
      const granted = await isPermissionGranted();
      setPermission(!asked ? 'prompt' : granted && enabled ? 'granted' : 'denied');
    }
    catch { setPermission('error'); }
  };
  const request = async () => {
    if (requesting || disposed) return;
    if (asked || read(ASKED)) { asked = true; await checkPermission(); return; }
    // The tap records the user's choice separately from OS permission. A later
    // Settings permission change can recover denial/error without a second prompt.
    requesting = true; asked = true; enabled = true;
    save(ASKED, true); save(ENABLED, true);
    try {
      const granted = await requestPermission() === 'granted';
      setPermission(granted ? 'granted' : 'denied');
    }
    catch { setPermission('error'); }
    finally { requesting = false; }
  };
  /** True only when the OS was asked to show the alert and accepted it. */
  const notify = async (id: string, body: string | (() => string), current = () => true, open?: () => void, callAction = false, about: 'message' | 'call' | 'live-call' = 'message'): Promise<boolean> => {
    if (disposed || seen.has(id)) return false;
    /** What keeps this one quiet: the mute for a message, "Ring ikke" for a ringing or missed call; nothing for the call in progress. */
    const quiet = () => about === 'message' ? muted() : about === 'call' ? callsQuiet() : false;
    if (quiet()) return false;
    seen.add(id);
    if (!enabled) return false;
    try {
      if (mobile) {
        // The permission answer can take a while: whatever the alert is about may be over by then.
        if (foreground() || !await isPermissionGranted() || disposed || quiet() || foreground() || !current()) return false;
        await invoke('plugin:notification|notify', { options: { title: t('notificationApp'), body, ...(ios ? { sound: PHONE_SOUND } : {}) } });
        return true;
      }
      const window = getCurrentWindow();
      if (await window.isFocused() || disposed || quiet()) return false;
      // Arrival never prompts: the visible explanation owns the permission tap.
      if (!await isPermissionGranted()) return false;
      // A listener must exist before the banner is sent, or the click is not reported.
      if (open) await listenForCalls();
      if (callAction) await registerActionTypes([{ id: 'bitsov-incoming-call', actions: [{ id: 'open-call', title: t('incomingOpenCall') }] }]);
      const focused = await window.isFocused();
      if (disposed || quiet() || focused || !current()) return false;
      // The locked macOS backend maps this sentinel to the OS default sound; Windows and
      // Linux use their own default message sound names.
      // The JS sendNotification wrapper discards its promise. Await the same plugin
      // command so native failures become visible in Settings instead of unhandled errors.
      // Every Mac banner has the system sound, a ringing call's included. Its body is read only now,
      // so it says what is known at the moment it is sent.
      const notificationId = open ? nextCallNotification++ : undefined;
      if (open) callActions.set(notificationId!, { current, open, actions: callAction ? ['tap', 'open-call'] : ['tap'] });
      await invoke('plugin:notification|notify', { options: { title: t('notificationApp'), body: typeof body === 'function' ? body() : body, sound,
        ...(open ? { id: notificationId } : {}), ...(callAction ? { actionTypeId: 'bitsov-incoming-call' } : {}) } });
      return true;
    } catch { if (!disposed) setPermission('error'); return false; }
  };
  /**
   * Phones: `notify` within the overall cap. A slot is held while the alert is pending (so a
   * burst cannot pass the cap) and given back when nothing was shown.
   */
  const notifyPhone = async (id: string, body: string, about: 'message' | 'call' = 'message'): Promise<boolean> => {
    const at = now();
    while (shownThisMinute.length > 0 && at - shownThisMinute[0] >= MINUTE_MS) shownThisMinute.shift();
    if (shownThisMinute.length >= PHONE_NOTIFY_PER_MINUTE) return false;
    shownThisMinute.push(at);
    const shown = await notify(id, body, undefined, undefined, false, about);
    if (!shown) {
      const slot = shownThisMinute.indexOf(at);
      if (slot >= 0) shownThisMinute.splice(slot, 1);
    }
    return shown;
  };
  /** Mac: bounce the Dock for a ringing call while the window is not in front. Needs no notification permission. */
  /** The window is hidden or not in front, read from the page at once (no round trip that a settle could overtake). */
  const away = () => typeof document !== 'undefined' && (document.visibilityState !== 'visible' || !document.hasFocus());
  /** Drops the calls that no longer ring; with none left the timer stops, so no bounce can follow. */
  const pruneBounces = () => {
    for (const [id, current] of bouncing) if (!current()) bouncing.delete(id);
    if (bouncing.size === 0 && bounceTimer !== undefined) { clearInterval(bounceTimer); bounceTimer = undefined; }
  };
  /** One bounce, asked for synchronously right after the checks; nothing awaits in between. */
  const bounceOnce = () => {
    if (disposed || callsQuiet() || !away()) return;
    void Promise.resolve(getCurrentWindow().requestUserAttention(DOCK_BOUNCE)).catch(() => { /* The Dock is a courtesy. */ });
  };
  /** Mac: bounce the Dock for a ringing call while the window is away, at once and then now and then. Needs no permission. */
  const bounce = (id: string, current: () => boolean) => {
    if (bounced.has(id) || disposed || !current()) return;
    bounced.add(id);
    bouncing.set(id, current);
    try { bounceOnce(); } catch { /* The ring and the banner do not depend on it. */ }
    bounceTimer ??= setInterval(() => {
      pruneBounces();
      if (bouncing.size > 0) { try { bounceOnce(); } catch { /* as above */ } }
    }, DOCK_BOUNCE_EVERY_MS);
  };
  /** While the card is still reading its price (`undefined`): at most `CALL_PRICE_WAIT_MS`, or until the call ends. */
  const priceSettled = async (ceiling: () => string | null | undefined, current: () => boolean) => {
    const until = Date.now() + CALL_PRICE_WAIT_MS;
    while (!disposed && current() && ceiling() === undefined && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, CALL_PRICE_POLL_MS));
    }
  };
  const name = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 80) || t('notificationSomeone');
  return {
    permission, muted, deferred, checkPermission, request, calls,
    /** Mac: offer permission once at first run, until it is answered or put off. */
    offerOnMac: () => calls && permission() === 'prompt' && !deferred(),
    /** Mac: the Dock badge carries the unread total; nothing at zero. Other systems: no badge. */
    badge(total: number) {
      if (!calls || disposed) return;
      const next = Math.max(0, Math.floor(total));
      if (next === badgeShown) return;
      badgeShown = next;
      void Promise.resolve().then(() => getCurrentWindow().setBadgeCount(next > 0 ? next : undefined)).catch(() => {});
    },
    /** Phones: offer permission only once a real message has arrived, not yet asked, not put off. */
    offerOnPhone: () => mobile && heard() && permission() === 'prompt' && !deferred(),
    setMuted(value: boolean) { updateMuted(value); save(MUTED, value); },
    defer() { setDeferred(true); save(DEFERRED, true); },
    /** `open`: Mac only, what a click on the banner opens (the chat it is about). */
    message(message: Message, ownId: string, senderName: string, open?: () => void) {
      if (message.sender.toLowerCase() === ownId.toLowerCase() || !((message.payment_amount_msat ?? 0) > 0) || ![0, 200].includes(message.kind)) return;
      // A muted person's messages raise no notification. Their calls still ring: only "Ring ikke" quiets calls.
      if (isPersonMuted(message.sender)) return;
      if (mobile) {
        if (!heard()) { setHeard(true); save(HEARD, true); }
        const contact = message.sender.toLowerCase();
        const last = lastByContact.get(contact);
        if (last !== undefined && now() - last < PHONE_NOTIFY_COOLDOWN_MS) return;
        // Held while the alert is pending, so a burst gets one alert. An alert that was not shown
        // (app in view, muted, no permission, an error) gives the time back: the next one may show.
        const held = now();
        lastByContact.set(contact, held);
        void notifyPhone(`message:${message.id}`, t('notificationNewMessage')).then((shown) => {
          if (shown || lastByContact.get(contact) !== held) return;
          if (last === undefined) lastByContact.delete(contact); else lastByContact.set(contact, last);
        });
        return;
      }
      if (calls) {
        // One banner per contact per cooldown, as on phones; the next one says how many came meanwhile.
        const key = `message:${message.id}`;
        if (disposed || seen.has(key)) return;
        const contact = message.sender.toLowerCase();
        const held = (heldByContact.get(contact) ?? 0) + 1;
        const last = lastByContact.get(contact);
        if (last !== undefined && now() - last < PHONE_NOTIFY_COOLDOWN_MS) { seen.add(key); heldByContact.set(contact, held); return; }
        const at = now();
        lastByContact.set(contact, at);
        heldByContact.delete(contact);
        const who = name(senderName);
        void notify(key, held > 1 ? t('notificationMessages', who, held) : t('notificationMessage', who), undefined, open).then((shown) => {
          // Not shown (window in front, muted, no permission, an error): the next one may show.
          if (shown || lastByContact.get(contact) !== at) return;
          if (last === undefined) lastByContact.delete(contact); else lastByContact.set(contact, last);
          heldByContact.delete(contact);
        });
        return;
      }
      // Windows and Linux show a generic line: no sender identifier and no message content.
      void notify(`message:${message.id}`, t('notificationNewMessage'));
    },
    /**
     * A ringing call. Mac: one banner with the system sound, saying the most answering costs when
     * `ceiling` gives the figure the call card shows, and that declining is free; and a Dock bounce
     * while the window is not in front. `ceiling` is `undefined` while the card reads its price (the
     * banner waits a little), `null` once the card is known to show no figure (it goes at once).
     */
    call(id: string, callerName: string, current: () => boolean = () => true, open?: () => void, ceiling?: () => string | null | undefined) {
      if (!calls) return;
      const body = () => {
        const most = ceiling?.() ?? null;
        return `${t('notificationCall', name(callerName))}\n${most === null ? t('notificationCallFree') : t('notificationCallCeiling', most)}`;
      };
      const key = `call:${id}`;
      // "Ring ikke": the card shows in the app, nothing else. Asked again when it rings next.
      if (callsQuiet()) return;
      // The Dock bounces at once, whether or not a banner can be shown (it needs no permission).
      bounce(key, current);
      if (!ceiling) { void notify(key, body, current, open, !!open, 'call'); return; }
      // The card reads its price a moment after the ring: wait for it a little, never long.
      if (seen.has(key) || pricing.has(key)) return;
      pricing.add(key);
      void priceSettled(ceiling, current).then(() => {
        pricing.delete(key);
        // A call that ended meanwhile gets no banner.
        if (!disposed && current()) void notify(key, body, current, open, !!open, 'call');
      });
    },
    /**
     * Mac: a call that no longer rings bounces no more; with none left the Dock stays still. Each bounce
     * is a single one, so nothing needs stopping. The banner itself cannot be withdrawn on macOS.
     */
    callSettled() { pruneBounces(); },
    /**
     * An incoming call that rang out unanswered, said once. Phones: without a name (the lock
     * screen is public). A Mac names the caller, as its ringing alert already does. Windows and
     * Linux: nothing, as with calls. It never places or answers a call.
     */
    missedCall(id: string, callerName = '') {
      if (callsQuiet()) return;
      if (mobile) void notifyPhone(`missed:${id}`, t('notificationMissedCall'), 'call');
      else if (calls) void notify(`missed:${id}`, t('notificationMissedCallFrom', name(callerName)), undefined, undefined, false, 'call');
    },
    /**
     * Phones: the call's own countdown has started because the app left the screen. Said where
     * the owner is looking, without a name (the lock screen is public) and without a number of
     * seconds, which would be less by the time it is read. Not under the per-minute cap: it is
     * about a call that is being paid for. It never ends or keeps a call. `current` is asked
     * again just before sending: a call that ended, or a countdown that ran out, while the phone
     * was answering about permission gets no alert at all.
     */
    /**
     * Mac: an outgoing call's held time ends in two minutes and the window is not in front. Said
     * once per held time (`id` names the call and its minutes), with the system sound; a click
     * opens the call, where the press to go on is. It never goes on by itself.
     */
    callEndsSoon(id: string, calleeName: string, current: () => boolean, open: () => void) {
      // Given once per held time, and only when it was really sent: a tick while the window is in
      // front spends nothing, so leaving the window later still gets the banner. One ask at a time.
      if (!calls || endsSoonGiven.has(id) || endsSoonAsking.has(id)) return;
      endsSoonAsking.add(id);
      // About the call in progress: muting messages (or "Ring ikke") never silences it.
      void notify(`ends-soon:${id}:${++endsSoonTries}`, t('notificationCallEndsSoon', name(calleeName)), current, open, false, 'live-call')
        .then((given) => { if (given) endsSoonGiven.add(id); })
        .finally(() => endsSoonAsking.delete(id));
    },
    callStopping(id: string, current?: () => boolean) { if (mobile) void notify(`call-stopping:${id}`, t('notificationCallStopping'), current, undefined, false, 'live-call'); },
    dispose() {
      // The Dock badge outlives this page's shell (a locked box unmounts it): leave it clear.
      if (calls && badgeShown !== 0) void Promise.resolve().then(() => getCurrentWindow().setBadgeCount(undefined)).catch(() => {});
      badgeShown = null;
      disposed = true; seen.clear(); endsSoonGiven.clear(); endsSoonAsking.clear(); callActions.clear(); heldByContact.clear(); bounced.clear(); bouncing.clear(); pricing.clear();
      if (bounceTimer !== undefined) { clearInterval(bounceTimer); bounceTimer = undefined; }
      void listener?.then(l => l.unregister()).catch(() => {});
    },
  };
}
export type MessageNotifications = ReturnType<typeof createMessageNotifications>;

export function NotificationSettings(props: { notifications: MessageNotifications; offer?: boolean }) {
  const n = props.notifications;
  return <Show when={!props.offer || n.permission() === 'error' || (n.permission() === 'prompt' && !n.deferred())}>
    <section class="panel" data-notification-settings>
      <h3>{t('notificationTitle')}</h3>
      <p class="hint">{t('notificationReason')}</p>
      <Show when={n.permission() === 'prompt'}>
        <button type="button" class="soft" data-notification-enable onClick={() => void n.request()}>{t('notificationEnable')}</button>
        <Show when={props.offer}><button type="button" class="link" onClick={n.defer}>{t('obNotNow')}</button></Show>
      </Show>
      <Show when={!props.offer && n.permission() === 'granted'}><p role="status">{t('notificationGranted')}</p></Show>
      <Show when={n.permission() === 'denied'}><p role="status">{t('notificationDenied')}</p></Show>
      <Show when={n.permission() === 'error'}><p role="status">{t('notificationError')}</p></Show>
      <Show when={!props.offer}>
        <label><input type="checkbox" data-notification-mute checked={n.muted()} onChange={e => n.setMuted(e.currentTarget.checked)} />{t('notificationMute')}</label>
      </Show>
      <Show when={!props.offer || n.permission() === 'error'}>
        <button type="button" class="link" onClick={() => void n.checkPermission()}>{t('notificationCheck')}</button>
      </Show>
    </section>
  </Show>;
}
