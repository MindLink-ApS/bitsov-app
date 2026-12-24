import { createSignal } from 'solid-js';
import { t } from './i18n';

/** `getUserMedia` is missing here: the OS or this build gives the app no microphone or camera. */
export const NO_MEDIA_DEVICES = 'MediaDevicesUnavailable';

/**
 * The one door to the microphone and the camera: calls, meetings, voice notes, the offer to ask
 * for the microphone and the camera that reads a link all open here (`tests/capture-ends.test.tsx`
 * lists them and fails when something opens its own). So one call, {@link releaseCaptures}, closes
 * whatever is open, and nothing listens or films behind a hidden window or a locked page.
 */
const held = new Set<MediaStream>();
const holders = new Set<() => void>();
/** Moves at every release: a system dialog answered after one opens nothing. */
let released = 0;
const stop = (stream: MediaStream) => {
  for (const track of stream.getTracks()) { try { track.stop(); } catch { /* Stop the others regardless. */ } }
};

/** Whether the OS and this build give the app a microphone or camera at all. */
export const canCapture = () => typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';

/** The microphone's last answer in this run, where it was asked for: allowed, refused, or not asked yet (null). */
const [mic, setMic] = createSignal<'ok' | 'naegtet' | null>(null);
export const micSeen = mic;
const refused = (error: unknown) => {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : '';
  return name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError';
};

export async function openCapture(constraints: MediaStreamConstraints): Promise<MediaStream> {
  if (!canCapture()) throw Object.assign(new Error(t('caNoMediaDevicesInThisWebview')), { name: NO_MEDIA_DEVICES });
  const at = released;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    // Refused with the camera asked for too, it may be the camera alone: the system's permission read says the rest.
    if (constraints.audio && !constraints.video && refused(error)) setMic('naegtet');
    throw error;
  }
  if (constraints.audio) setMic('ok');
  if (at !== released) {
    stop(stream);
    throw Object.assign(new Error('The capture was closed before it opened.'), { name: 'AbortError' });
  }
  for (const old of held) if (old.getTracks().every((track) => track.readyState === 'ended')) held.delete(old);
  held.add(stream);
  return stream;
}

/** A holder's own way out (a recording kept as a clip, a camera view taken down), run before the streams are stopped. Returns the unsubscribe. */
export function onCaptureRelease(end: () => void): () => void {
  holders.add(end);
  return () => { holders.delete(end); };
}

/** The window hides, or the page is locked or gone: every capture ends, open or still being asked for. */
export function releaseCaptures(): void {
  released += 1;
  for (const end of [...holders]) { try { end(); } catch { /* The streams below are stopped regardless. */ } }
  held.forEach(stop);
  held.clear();
}
