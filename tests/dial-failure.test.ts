import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { hostText } from '../src/control/hostCopy';
import { DIAL_HOST_SENTENCES, plainDialFailure } from '../src/control/dialFailure';

afterEach(() => setLanguagePref('en'));

const UNREACHED = 'We could not reach their box just now. Nothing was sent and nothing was paid. Try again in a little while.';
const ELSEWHERE = 'This card did not lead to their box. Nothing was sent and nothing was paid. Ask them for a fresh card.';
const OWN_CARD = 'This is your own card. Nothing was sent and nothing was paid.';
const LOCAL = 'This card points to a local network address. Allow it on the card first. Nothing was sent and nothing was paid.';
const OWN_NODE = 'Your box did not answer just now. Nothing was sent and nothing was paid. Try again in a little while.';

// The plain sentences the host's open_front_door returns itself, read from its source.
const openFrontDoor = (() => {
  const src = readFileSync(join(__dirname, '../src-tauri/src/app.rs'), 'utf8');
  const start = src.indexOf('async fn open_front_door(');
  return src.slice(start, src.indexOf('\n}\n', start));
})();
const ownSentences = [...openFrontDoor.matchAll(/(?:Err\(|format!\(\s*)"([A-Z][^"]+)"/g)].map((m) => m[1]);

describe('a failed card dial, in plain words', () => {
  it("the host's own plain sentences are the allow-list, and each is kept as is", () => {
    expect(ownSentences.length).toBeGreaterThanOrEqual(4);
    expect([...ownSentences].sort()).toEqual([...DIAL_HOST_SENTENCES].sort());
    for (const own of ownSentences) {
      const shown = own.replace('{}', 'the card address');
      expect(plainDialFailure(shown)).toBe(shown);
      setLanguagePref('da');
      expect(plainDialFailure(shown)).toBe(hostText(shown, 'da'));
      expect(plainDialFailure(hostText(shown, 'da'))).toBe(hostText(shown, 'da'));
      setLanguagePref('en');
    }
  });

  it('any other text never reaches the owner as is', () => {
    for (const raw of ['peer_not_ready:not_synced', 'node is not authenticated yet',
      'only the main window can do this', 'IPC call failed: channel closed', 'Recipient is offline.',
      '/front-door/open: not sent, its authority ended', '/front-door/open failed (503)',
      '/front-door/open decode failed: expected value at line 1 column 1', { code: 'node', message: 'Recipient is offline.' }]) {
      expect(plainDialFailure(raw)).toBe(UNREACHED);
    }
  });

  it("the app's own words for a box that cannot see the chain are kept", () => {
    expect(plainDialFailure('not_ready:chain_unavailable')).toBe("Your box can't see the Bitcoin chain right now; nothing was paid; try again later.");
  });

  it('your own card, a card that cannot be dialled, and a local address each say what to do', () => {
    expect(plainDialFailure('/front-door/open failed (400): front_door_invalid: this is your own front door')).toBe(OWN_CARD);
    expect(plainDialFailure('/front-door/open failed (400): front_door_invalid: the card endpoint is not dialable')).toBe(ELSEWHERE);
    expect(plainDialFailure('/front-door/open: the node connected to someone else')).toBe(ELSEWHERE);
    expect(plainDialFailure('/front-door/open: the node dialed an address this front door does not allow')).toBe(ELSEWHERE);
    expect(plainDialFailure('/front-door/open failed (400): front_door_local_consent_required: approve the displayed local peer endpoint before knocking')).toBe(LOCAL);
  });

  it('when your own box did not answer, it does not blame their box', () => {
    for (const raw of ['/front-door/open request failed: error sending request for url',
      '/front-door/open response read failed: connection reset']) {
      expect(plainDialFailure(raw)).toBe(OWN_NODE);
    }
  });
});
