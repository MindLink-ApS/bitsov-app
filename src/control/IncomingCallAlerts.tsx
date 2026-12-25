import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { t } from '../i18n';
import { shownPhase, type CallView } from './call';
import { appPlatform } from '../platform';
import { ringtoneStopped } from './escapeStack';
import ringUrl from '../assets/incoming-ring.wav';
import './ringSound.css';

/** A ringtone that has not moved this long after it was started is taken as silent. */
export const RING_HEARD_MS = 2_000;

/**
 * The one owner of the incoming ringtone. Local media playback uses the system
 * output volume and mute setting. `quiet`: calls the owner quieted (Escape on
 * the ringing card) stop ringing here and stay on screen, still announced once.
 *
 * A ringtone the webview refuses, cannot load or loses to another app is said on
 * the screen, with a press that starts it: a call never rings silently unsaid.
 * A press that could not start it says only that, and the press stays.
 * A press is asked about like the first try: play() alone is not believed, and a
 * sound not heard a moment after the press could not start.
 * A ringtone heard after all (a late start, or one the webview took up again)
 * takes the line back by itself.
 * Volume zero and a phone's own sound settings cannot be read here. On an iPhone
 * the first touch also starts the ringtone muted once, so WebKit lets that
 * element play later without a touch. Nothing rings while the app is suspended.
 *
 * play() settles later: the call may have ended or been quieted meanwhile. A
 * sound is its call's only while it is the one in `sounds` under that call;
 * after every wait this is asked again, and a sound that is no one's is stopped.
 */
export function IncomingCallAlerts(props: { view: CallView; waiting: CallView[]; nameOf: (peer: string) => string; quiet?: (id: string) => boolean }) {
  const sounds = new Map<string, HTMLAudioElement>();
  /**
   * Per ringing sound. `ask`: a moment from now, say whether it is heard (`pressed`: this try was a press).
   * `tell`: what its start came to. `off`: takes away its listeners and the timer of `ask`.
   */
  const watches = new Map<string, { ask: (pressed: boolean) => void; tell: (started: boolean, pressed: boolean) => void; off: () => void }>();
  const heardWaiting = new Set<string>();
  /** The call ringing without sound; `failed` once a press could not start it either. The press stays: the next one may. */
  const [soundless, setSoundless] = createSignal<{ id: string; failed: boolean } | null>(null);
  let touched: HTMLAudioElement | null = null;
  onMount(() => {
    if (appPlatform() !== 'ios') return;
    let gone = false;
    const unlock = () => {
      const audio = new Audio(ringUrl);
      audio.muted = true;
      void Promise.resolve(audio.play()).then(() => {
        audio.pause(); audio.currentTime = 0; audio.muted = false;
        touched = audio;
      }).catch(() => { /* The next touch tries again, while this is on the screen. */ if (!gone) document.addEventListener('touchend', unlock, { once: true }); });
    };
    document.addEventListener('touchend', unlock, { once: true });
    onCleanup(() => { gone = true; document.removeEventListener('touchend', unlock); });
  });
  const incoming = () => [props.view, ...props.waiting].filter(v => v.phase === 'incoming' && !v.silenced && v.callId && v.peer);
  const ringing = () => incoming().filter(v => !props.quiet?.(`${v.peer}:${v.callId}`));
  const silence = (audio: HTMLAudioElement) => { audio.pause(); audio.currentTime = 0; };
  /** Playing and past its start: as much as can be read here of a sound being heard. */
  const heard = (audio: HTMLAudioElement) => !audio.paused && audio.currentTime > 0;
  const stop = (id: string) => {
    const audio = sounds.get(id);
    // Out of the map first: a pause from here is not a lost ringtone.
    // Its listeners and timer go with it: nothing late is left to speak about a call that is gone.
    // The Escape stack is told only of a sound that was heard until now: for a moment, Escape in a sheet with
    // the focus is still about that ringtone. One that made no sound, or a short tone long over, took no press.
    if (audio) {
      const sounded = heard(audio);
      sounds.delete(id); watches.get(id)?.off(); watches.delete(id); silence(audio);
      if (sounded) ringtoneStopped();
    }
    if (soundless()?.id === id) setSoundless(null);
  };
  /**
   * Starts a sound for its call. True: it plays. False: it could not start. Null: while it
   * was starting the call ended, was quieted or got another sound, so this one is stopped
   * and there is nothing to say about it.
   */
  const start = async (id: string, audio: HTMLAudioElement): Promise<boolean | null> => {
    let started = true;
    try { await audio.play(); } catch { started = false; }
    if (sounds.get(id) === audio) return started;
    silence(audio);
    return null;
  };
  createEffect(() => {
    const calls = ringing();
    for (const id of sounds.keys()) if (!calls.some(v => `${v.peer}:${v.callId}` === id)) stop(id);
    for (const call of calls) {
      const id = `${call.peer}:${call.callId}`;
      const waiting = call !== props.view;
      if (sounds.has(id) || (waiting && heardWaiting.has(id))) continue;
      const audio = (!waiting && touched) || new Audio(ringUrl);
      if (audio === touched) touched = null;
      audio.loop = !waiting;
      audio.volume = waiting ? 0.25 : 0.7;
      sounds.set(id, audio);
      if (waiting) heardWaiting.add(id);
      // A refused ringtone never interrupts signalling or hides the card; it is said on the screen.
      if (!waiting) {
        const own = () => sounds.get(id) === audio;
        // What is already said about this call stays: a late pause does not take back what a failed press said.
        const silent = () => { if (own()) setSoundless(said => said?.id === id ? said : { id, failed: false }); };
        const failed = () => { if (own()) setSoundless({ id, failed: true }); };
        // One wait at a time: a press starts it again, so the first try's wait never speaks about a press.
        let asked: ReturnType<typeof setTimeout> | undefined;
        // Heard: whatever was said about this call's sound is taken back, and the wait is over.
        // A sound lost after that is the pause listener's to say, never a start that failed.
        const moved = () => {
          if (!own() || !heard(audio)) return;
          clearTimeout(asked);
          if (soundless()?.id === id) setSoundless(null);
        };
        const ask = (pressed: boolean) => {
          clearTimeout(asked);
          asked = setTimeout(() => { if (heard(audio)) moved(); else if (pressed) failed(); else silent(); }, RING_HEARD_MS);
        };
        const tell = (started: boolean, pressed: boolean) => { if (started) moved(); else if (pressed) failed(); else silent(); };
        audio.addEventListener('pause', silent);
        audio.addEventListener('timeupdate', moved);
        watches.set(id, { ask, tell, off: () => { audio.removeEventListener('pause', silent); audio.removeEventListener('timeupdate', moved); clearTimeout(asked); } });
        ask(false);
      }
      // Not null: the sound is still this call's, so the watch is this sound's.
      void start(id, audio).then(started => { if (started !== null) watches.get(id)?.tell(started, false); });
    }
  });
  onCleanup(() => { for (const id of sounds.keys()) stop(id); });
  const turnOn = async () => {
    const id = soundless()?.id;
    const audio = id && sounds.get(id);
    const watch = id && watches.get(id);
    if (!id || !audio || !watch) return;
    // The wait runs from the press: a play() that never settles still gets its word.
    watch.ask(true);
    const started = await start(id, audio);
    if (started !== null) watch.tell(started, true);
  };
  return <>
    <span class="sr-only" role="alert" aria-live="assertive" aria-atomic="true" data-incoming-announcement>
      {incoming().map(v => t('notificationCall', props.nameOf(v.peer!))).join('. ')}
    </span>
    <Show when={soundless()}>{(s) => (
      <div class="ring-soundless" role="status" data-ring-soundless>
        <span>{t(s().failed ? 'ringSoundFailed' : 'ringNoSound')}</span>
        <button type="button" class="primary" data-ring-sound-on onClick={() => void turnOn()}>{t('ringSoundOn')}</button>
      </div>
    )}</Show>
  </>;
}

/** Ringback cadence: a soft 425 Hz tone, 1 s on and 4 s off, as on a European phone line. */
export const RINGBACK_HZ = 425;
export const RINGBACK_ON_MS = 1_000;
export const RINGBACK_PERIOD_MS = 5_000;
const RINGBACK_GAIN = 0.06;

type Ctx = Pick<AudioContext, 'createOscillator' | 'createGain' | 'destination' | 'currentTime' | 'resume' | 'close'>;

/**
 * While our outgoing call rings (their node took the offer), a soft
 * repeating ringback on this device only: generated here, played to the
 * local output, never sent into the call. It stops on connect, end, cancel
 * or timeout (any phase other than ringing). A webview that refuses audio
 * (autoplay, no AudioContext) only stays silent; the call goes on as before.
 */
export function OutgoingRingback(props: { view: CallView; audioContext?: () => Ctx }) {
  let ctx: Ctx | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let playing: string | null = null;
  const beep = () => {
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = ctx.currentTime;
      osc.frequency.value = RINGBACK_HZ;
      // Short ramps: no click at the start or end of each tone.
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(RINGBACK_GAIN, t0 + 0.05);
      gain.gain.setValueAtTime(RINGBACK_GAIN, t0 + RINGBACK_ON_MS / 1000 - 0.05);
      gain.gain.linearRampToValueAtTime(0, t0 + RINGBACK_ON_MS / 1000);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + RINGBACK_ON_MS / 1000);
    } catch { /* No audio here: the ring stays silent. */ }
  };
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    playing = null;
    const c = ctx;
    ctx = null;
    if (c) void Promise.resolve().then(() => c.close()).catch(() => {});
  };
  createEffect(() => {
    const v = props.view;
    const id = v.outgoing && v.phase === 'ringing' && !v.silenced && v.callId ? `${v.peer}:${v.callId}` : null;
    if (id === playing) return;
    stop();
    if (!id) return;
    try {
      ctx = props.audioContext ? props.audioContext() : new AudioContext();
    } catch { return; }
    playing = id;
    // A context the webview keeps suspended (autoplay) never interrupts the call.
    void Promise.resolve().then(() => ctx?.resume()).catch(() => {});
    beep();
    timer = setInterval(beep, RINGBACK_PERIOD_MS);
  });
  onCleanup(stop);
  return null;
}

/** One short cue: tones of `ms` each, back to back with a short gap. */
export type CallCue = { hz: number[]; ms: number };
const CUE_GAIN = 0.05;
const CUE_GAP_MS = 60;
/** Connected (or back after a drop): two rising notes. */
export const CUE_CONNECTED: CallCue = { hz: [523, 659], ms: 110 };
/** The connection dropped: one low, quiet note, then silence while it tries again. */
export const CUE_INTERRUPTED: CallCue = { hz: [392], ms: 160 };
/** Ended, declined, no answer or failed: two falling notes. The card says which. */
export const CUE_ENDED: CallCue = { hz: [659, 440], ms: 130 };
/** Busy: three short beeps on one note. */
export const CUE_BUSY: CallCue = { hz: [480, 480, 480], ms: 120 };

/** Which cue, if any, a change of the card's state plays. Pure: each change plays at most one. */
export function cueFor(prev: { callId: string | null; phase: string } | null, v: CallView): CallCue | null {
  if (!v.callId || v.silenced) return null;
  const phase = shownPhase(v);
  const was = prev && prev.callId === v.callId ? prev.phase : null;
  if (phase === was) return null;
  if (phase === 'live' && (was === 'connecting' || was === 'reconnecting' || was === 'ringing')) return CUE_CONNECTED;
  if (phase === 'reconnecting' && was === 'live') return CUE_INTERRUPTED;
  if (phase === 'ended' && was !== null && was !== 'incoming') return v.reason === 'busy' ? CUE_BUSY : CUE_ENDED;
  return null;
}

/**
 * Short state cues on this device only, never sent into the call: connected,
 * dropped, ended and busy. One cue per change of state (no repeats on status
 * updates), none for an incoming call (its ringtone above owns that) and none
 * for a ringing outgoing call (the ringback owns that). A webview that refuses
 * audio only stays silent.
 */
export function CallCues(props: { view: CallView; audioContext?: () => Ctx }) {
  let prev: { callId: string | null; phase: string } | null = null;
  const contexts = new Set<Ctx>();
  const play = (cue: CallCue) => {
    let ctx: Ctx;
    try { ctx = props.audioContext ? props.audioContext() : new AudioContext(); } catch { return; }
    contexts.add(ctx);
    try {
      void Promise.resolve().then(() => ctx.resume()).catch(() => {});
      let at = ctx.currentTime;
      for (const hz of cue.hz) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(CUE_GAIN, at + 0.02);
        gain.gain.setValueAtTime(CUE_GAIN, at + cue.ms / 1000 - 0.02);
        gain.gain.linearRampToValueAtTime(0, at + cue.ms / 1000);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(at);
        osc.stop(at + cue.ms / 1000);
        at += (cue.ms + CUE_GAP_MS) / 1000;
      }
    } catch { /* No audio here: the cue stays silent. */ }
    const total = cue.hz.length * (cue.ms + CUE_GAP_MS) + 100;
    setTimeout(() => { contexts.delete(ctx); void Promise.resolve().then(() => ctx.close()).catch(() => {}); }, total);
  };
  createEffect(() => {
    const v = props.view;
    const cue = cueFor(prev, v);
    prev = { callId: v.callId, phase: shownPhase(v) };
    if (cue) play(cue);
  });
  onCleanup(() => { for (const c of contexts) void Promise.resolve().then(() => c.close()).catch(() => {}); contexts.clear(); });
  return null;
}
