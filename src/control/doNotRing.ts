import { createSignal, onCleanup } from 'solid-js';

/**
 * "Ring ikke" on this device: calls still arrive and show, quietly. No ringtone, no Dock bounce,
 * no ring banner, no missed-call banner. Each call still counts as missed as usual. It never
 * answers, declines, ends or pays anything, and the caller's side is not touched.
 *
 * Kept in local storage, so it outlives a restart and a sleep. A timed choice ends by itself at
 * its time, checked against the clock whenever a call needs the answer, so a page that slept past
 * the end rings again at once. A clock set back to before the choice was made ends it: a wrong
 * clock may make it ring, never keep it quiet. Only "until I turn it on again" has no end, and only
 * when it was chosen in so many words.
 */
export type DoNotRingKind = 'hour' | 'morning' | 'manual';
export type DoNotRingState = { kind: DoNotRingKind; from: number; until: number | null };

export const DO_NOT_RING_KEY = 'bitsov.calls.do-not-ring';
export const DO_NOT_RING_HOUR_MS = 3_600_000;
/** "Until 7 in the morning": the next 07:00 on this device's clock. */
export const DO_NOT_RING_MORNING_HOUR = 7;
/** How often a timed choice is looked at while nothing else happens. */
export const DO_NOT_RING_CHECK_MS = 15_000;
/** Longest a timed choice can last: a stored end further away than this is damaged and is dropped. */
const LONGEST_MS: Record<Exclude<DoNotRingKind, 'manual'>, number> = { hour: DO_NOT_RING_HOUR_MS, morning: 24 * DO_NOT_RING_HOUR_MS };

/** When a choice made at `now` ends; null for "until I turn it on again". */
export function doNotRingUntil(kind: DoNotRingKind, now: number): number | null {
  if (kind === 'hour') return now + DO_NOT_RING_HOUR_MS;
  if (kind === 'manual') return null;
  const end = new Date(now);
  end.setHours(DO_NOT_RING_MORNING_HOUR, 0, 0, 0);
  if (end.getTime() <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}

/** Whether a stored choice keeps calls quiet at `now`. Anything that does not add up rings. */
export function doNotRingActive(state: DoNotRingState | null, now: number): boolean {
  if (!state || !Number.isFinite(now) || !(now >= state.from)) return false;
  if (state.kind === 'manual') return state.until === null;
  if (state.until === null) return false;
  return now < state.until && state.until - state.from <= LONGEST_MS[state.kind];
}

function readStored(storage: Storage | undefined): DoNotRingState | null {
  try {
    const raw = storage?.getItem(DO_NOT_RING_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<DoNotRingState> | null;
    if (!s || !['hour', 'morning', 'manual'].includes(s.kind as string) || typeof s.from !== 'number' || !Number.isFinite(s.from)) return null;
    if (!(s.until === null || (typeof s.until === 'number' && Number.isFinite(s.until)))) return null;
    return { kind: s.kind as DoNotRingKind, from: s.from, until: s.until };
  } catch { return null; }
}

const browserStorage = (): Storage | undefined => { try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; } };

export function createDoNotRing(options: { now?: () => number; storage?: Storage } = {}) {
  const now = options.now ?? (() => Date.now());
  const storage = options.storage ?? browserStorage();
  const [state, setState] = createSignal<DoNotRingState | null>(readStored(storage));
  const [clock, setClock] = createSignal(now());
  const write = (next: DoNotRingState | null) => {
    setState(next);
    try { if (next) storage?.setItem(DO_NOT_RING_KEY, JSON.stringify(next)); else storage?.removeItem(DO_NOT_RING_KEY); } catch { /* This run still keeps it. */ }
  };
  /** Looks at the clock now: a choice that has ended (or no longer adds up) is cleared, here and in storage. */
  const check = () => {
    const at = now();
    setClock(at);
    const s = state();
    if (s && (s === over || !doNotRingActive(s, at))) write(null);
    else if (!s && readStored(storage)) write(null);
  };
  const timer = setInterval(check, DO_NOT_RING_CHECK_MS);
  // Back from sleep, or the window shown again: look at once rather than at the next tick.
  const wake = () => check();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', wake);
  if (typeof window !== 'undefined') { window.addEventListener('focus', wake); window.addEventListener('pageshow', wake); }
  onCleanup(() => {
    clearInterval(timer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', wake);
    if (typeof window !== 'undefined') { window.removeEventListener('focus', wake); window.removeEventListener('pageshow', wake); }
  });
  /** A choice once seen over stays over, even if the clock later reads inside it again. */
  let over: DoNotRingState | null = null;
  const holds = () => {
    clock();
    const s = state();
    if (!s || s === over) return null;
    if (doNotRingActive(s, now())) return s;
    over = s;
    queueMicrotask(() => { if (state() === s) write(null); });
    return null;
  };
  check();
  return {
    /** The stored choice while it holds (reactive, also to the clock). */
    state: holds,
    /** Calls are quiet right now. Read at the moment a call needs it, so a late timer never keeps one quiet. */
    on: () => holds() !== null,
    set: (kind: DoNotRingKind) => { const at = now(); setClock(at); write({ kind, from: at, until: doNotRingUntil(kind, at) }); },
    clear: () => { setClock(now()); write(null); },
    check,
  };
}
export type DoNotRing = ReturnType<typeof createDoNotRing>;

/** The same person ringing again this soon after their last call rings quietly (the card shows). */
export const REPEAT_RING_QUIET_MS = 30_000;
/** At most this many waiting cards show at once; the rest wait their turn behind one line. */
export const WAITING_CARDS_SHOWN = 2;
/** Missed calls from one person this close together fold into one row. */
export const MISSED_FOLD_MS = 10 * 60_000;

/**
 * A limit on this side only, like the one on message banners: a caller whose previous call came
 * in less than `REPEAT_RING_QUIET_MS` ago rings quietly. Measured from their previous call, quiet or
 * not, so a caller who keeps ringing stays quiet. Decided once, when the call first rings.
 */
export function createRepeatRings(now: () => number = () => Date.now()) {
  const lastByPeer = new Map<string, number>();
  const decided = new Map<string, boolean>();
  return {
    /** True when this call rings quietly because the same person rang just before. */
    quiet(peer: string, callId: string): boolean {
      const key = `${peer.toLowerCase()}:${callId}`;
      const known = decided.get(key);
      if (known !== undefined) return known;
      const at = now();
      const last = lastByPeer.get(peer.toLowerCase());
      const quiet = last !== undefined && at - last >= 0 && at - last < REPEAT_RING_QUIET_MS;
      lastByPeer.set(peer.toLowerCase(), at);
      decided.set(key, quiet);
      if (decided.size > 512) decided.delete(decided.keys().next().value!);
      return quiet;
    },
  };
}

type Missed = { id: string; callId: string; peer: string; at: number; media: 'audio' | 'video'; type: 'missed-call' };
export type FoldedMissed<M extends Missed = Missed> = M & { count: number; callIds: string[] };

/**
 * Missed calls from one person, of one kind, each within `MISSED_FOLD_MS` of the one before,
 * show as one row at the latest time: "Ubesvaret opkald ×n". Nothing is dropped from the record.
 */
export function foldMissed<M extends Missed>(rows: readonly M[]): FoldedMissed<M>[] {
  const out: FoldedMissed<M>[] = [];
  for (const r of [...rows].sort((a, b) => a.at - b.at)) {
    const last = out[out.length - 1];
    if (last && last.peer === r.peer && last.media === r.media && r.at - last.at <= MISSED_FOLD_MS) {
      out[out.length - 1] = { ...r, count: last.count + 1, callIds: [...last.callIds, r.callId] };
    } else out.push({ ...r, count: 1, callIds: [r.callId] });
  }
  return out;
}
