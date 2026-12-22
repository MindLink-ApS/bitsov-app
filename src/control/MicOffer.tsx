import { createSignal, Show } from 'solid-js';
import { t as tr } from '../i18n';
import { mediaDenied, type CallMedia } from './call';
import { MicAccessNote } from './MicAccessNote';
import { markMicAsked } from './micFirst';

/** Kept only on this device: the microphone has been offered once (allowed, refused or put off). */
export const MIC_OFFERED_KEY = 'bitsov.mic.offered';

/** Set when the app has once asked macOS for the microphone (a call did, or this offer). */
export const MIC_ASKED_KEY = 'bitsov.micAsked';
const readOffered = () => { try { return localStorage.getItem(MIC_OFFERED_KEY) === '1' || localStorage.getItem(MIC_ASKED_KEY) === '1'; } catch { return false; } };
const markOffered = () => { try { localStorage.setItem(MIC_OFFERED_KEY, '1'); } catch { /* Offered again next start. */ } };

type MicState = 'unknown' | 'prompt' | 'granted' | 'denied';

/**
 * One state for the whole app: whether the microphone was already asked for (by this offer or
 * by a call), and what the system answered. A call that asked updates it at once, so the offer
 * does not come again after a call, whichever of them asked first.
 */
const [micOffered, setMicOffered] = createSignal(readOffered());
const [micState, setMicState] = createSignal<MicState>('unknown');

/**
 * Every ask for the microphone goes through here (the offer and the call path): it is marked
 * asked before the system dialog can show, and the answer is kept when the system gives one.
 */
export async function askedMicrophone(getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>, c: MediaStreamConstraints): Promise<MediaStream> {
  if (c.audio) {
    // Right before the capture: the Ring confirm's first-time line (micFirst.ts) is said no more.
    markMicAsked();
    setMicOffered(true);
  }
  try {
    const stream = await getUserMedia(c);
    if (c.audio) setMicState('granted');
    return stream;
  } catch (error) {
    if (c.audio && mediaDenied(error)) setMicState('denied');
    throw error;
  }
}

/** Tests only: read the stored keys again, as a fresh start does. */
export function resetMicOfferForTests() { setMicOffered(readOffered()); setMicState('unknown'); }

/**
 * The Mac asks for the microphone the first time it is used. Without this, that is when a
 * friend's first call is answered: a system dialog in the middle of the ring. So the
 * microphone is offered once, at a calm moment (a contact exists, nothing rings, no other
 * offer is up), with one line before the system asks. Put off or refused, it is not offered
 * again: answering a call still asks, and the call card says what it waits for.
 */
export function createMicOffer(deps: {
  enabled: boolean;
  getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>;
  query?: () => Promise<PermissionState | null>;
}) {
  const offered = micOffered;
  const setOffered = setMicOffered;
  const state = micState;
  if (deps.enabled && !offered()) {
    // Where the system can say it, an allowed or refused microphone needs no offer.
    const query = deps.query ?? (async () => {
      const p = (navigator as Navigator & { permissions?: Permissions }).permissions;
      if (!p?.query) return null;
      return (await p.query({ name: 'microphone' as PermissionName })).state;
    });
    // An answer the app already has (a call asked meanwhile) is not overwritten by a late read.
    void query().then((s) => { if ((s === 'granted' || s === 'denied' || s === 'prompt') && micState() === 'unknown') setMicState(s); }, () => {});
  }
  return {
    /** Whether the offer may show now; `calm` is the shell's own say (no call, no other sheet or offer). */
    due: (contacts: number, calm: boolean) => deps.enabled && !offered() && contacts > 0 && calm && state() !== 'granted' && state() !== 'denied',
    /** The system's own dialog comes from here, after the line was read: never by itself. */
    ask: async (): Promise<'granted' | 'denied' | 'failed'> => {
      try {
        const stream = await askedMicrophone(deps.getUserMedia, { audio: true });
        stream.getTracks().forEach((t) => t.stop());
        return 'granted';
      } catch (error) {
        if (mediaDenied(error)) return 'denied';
        return 'failed';
      } finally {
        markOffered();
        setOffered(true);
      }
    },
    putOff: () => { markOffered(); setOffered(true); },
  };
}
export type MicOffer = ReturnType<typeof createMicOffer>;

export function MicOfferPanel(props: { offer: MicOffer; due: boolean }) {
  const [asking, setAsking] = createSignal(false);
  const [outcome, setOutcome] = createSignal<'granted' | 'denied' | 'failed' | null>(null);
  const media: CallMedia = 'audio';
  return (
    <Show when={props.due || outcome() === 'denied'}>
      <section class="panel" data-mic-offer={outcome() ?? (asking() ? 'asking' : 'ask')}>
        <Show when={outcome() !== 'denied'} fallback={<>
          <MicAccessNote media={media} />
          <button type="button" class="link" data-mic-offer-close onClick={() => setOutcome(null)}>{tr('uiClose')}</button>
        </>}>
          <h3>{tr('micOfferTitle')}</h3>
          <p class="hint" data-mic-offer-line>{tr('micOfferLine')}</p>
          <button type="button" class="soft" data-mic-offer-go disabled={asking()}
            onClick={() => { setAsking(true); void props.offer.ask().then((r) => { setAsking(false); setOutcome(r); }); }}>{tr('micOfferGo')}</button>
          <button type="button" class="link" data-mic-offer-later disabled={asking()} onClick={() => props.offer.putOff()}>{tr('obNotNow')}</button>
        </Show>
      </section>
    </Show>
  );
}
