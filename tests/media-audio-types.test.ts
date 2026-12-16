import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAYLOAD_HELLO, PAYLOAD_OPUS, PAYLOAD_PCMU } from '../src/control/mediaFrame';

/**
 * The host pays a call minute only while it has seen audio from this device, and
 * it knows audio by the payload's type byte (`is_audio_payload` in
 * `src-tauri/src/control/media.rs`). A type added to the app and not to that
 * check would leave every minute of such a call unpaid. So the app's audio
 * payload types are listed here, and the list is held against both sides.
 */
const AUDIO = { PAYLOAD_PCMU, PAYLOAD_OPUS };
const NOT_AUDIO = { PAYLOAD_HELLO };

describe('the payload types the host counts as call audio', () => {
  it('are exactly the audio types the app can send', () => {
    const frame = readFileSync('src/control/mediaFrame.ts', 'utf8');
    const declared = [...frame.matchAll(/^export const (PAYLOAD_[A-Z_]+) = (0x[0-9a-fA-F]+);/gm)].map((m) => [m[1], Number(m[2])] as const);
    // A new payload type: add it to AUDIO or NOT_AUDIO here, and an audio one to `is_audio_payload` too.
    expect(Object.fromEntries(declared)).toEqual({ ...AUDIO, ...NOT_AUDIO });

    const host = readFileSync('src-tauri/src/control/media.rs', 'utf8');
    const check = /pub fn is_audio_payload\(payload: &\[u8\]\) -> bool \{\s*payload\.len\(\) > 1 && matches!\(payload\[0\], ([^)]*)\)\s*\}/.exec(host);
    expect(check, 'is_audio_payload has the shape this test reads').not.toBeNull();
    const counted = check![1].split('|').map((t) => Number(t.trim())).sort();
    expect(counted).toEqual(Object.values(AUDIO).sort());
    for (const other of Object.values(NOT_AUDIO)) expect(counted).not.toContain(other);
  });
});
