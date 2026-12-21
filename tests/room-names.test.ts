import { afterEach, describe, expect, it } from 'vitest';
import { roomName } from '../src/control/room';
import { setLanguagePref } from '../src/i18n';

/**
 * A room without a name of its own is named by its other members: at most two names, then a count.
 * An unnamed member (null) is counted, never written out, so two unnamed members never read
 * "New contact, New contact".
 */
describe('default room names', () => {
  afterEach(() => setLanguagePref('en'));

  it('English: two names, then a count; unnamed members are counted, not repeated', () => {
    setLanguagePref('en');
    expect(roomName(['Maya'])).toBe('Maya');
    expect(roomName(['Maya', 'Josh'])).toBe('Maya and Josh');
    expect(roomName(['Maya', 'Josh', 'Oliver'])).toBe('Maya, Josh and 1 more');
    expect(roomName(['Maya', null, 'Josh'])).toBe('Maya, Josh and 1 more');
    expect(roomName(['Maya', null])).toBe('Maya and 1 new contact');
    expect(roomName([null, 'Maya', null])).toBe('Maya and 2 new contacts');
    expect(roomName([null])).toBe('New contact');
    expect(roomName([null, null])).toBe('Room with 2 new contacts');
    expect(roomName([null, null, null])).toBe('Room with 3 new contacts');
    expect(roomName([])).toBe('Room');
  });

  it('Danish: the same rule in Danish words', () => {
    setLanguagePref('da');
    expect(roomName(['Maya', 'Josh'])).toBe('Maya og Josh');
    expect(roomName(['Maya', 'Josh', null])).toBe('Maya, Josh og 1 mere');
    expect(roomName(['Maya', null])).toBe('Maya og 1 ny kontakt');
    expect(roomName(['Maya', null, null])).toBe('Maya og 2 nye kontakter');
    expect(roomName([null])).toBe('Ny kontakt');
    expect(roomName([null, null])).toBe('Rum med 2 nye kontakter');
  });

  it('never repeats the unnamed word, in either language', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      for (const names of [[null, null], [null, null, null], ['Maya', null, null]]) {
        const said = roomName(names);
        expect(said.match(/New contact|Ny kontakt/gi)?.length ?? 0, `${lang}: ${said}`).toBeLessThanOrEqual(1);
      }
    }
  });
});
