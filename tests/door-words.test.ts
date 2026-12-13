import { describe, expect, it } from 'vitest';
import { appDa, appEn } from '../src/appCopy';

// D7's words for what a door is. Never "once": someone who reconnects can be asked to pay again.
describe('the door, said in plain words', () => {
  it('their door and your door read as D7 ruled, in English and Danish', () => {
    expect(appEn.doorTheirsExplained).toBe('Their door: what {0} charges a new contact to reach them the first time.');
    expect(appDa.doorTheirsExplained).toBe('Deres dør: det, {0} tager for, at en ny kontakt kan nå dem første gang.');
    expect(appEn.doorYoursExplained).toBe('Your door: what strangers pay to reach you the first time. You set it.');
    expect(appEn.doorTheirsExplainedNoName).toBe('Their door: what they charge a new contact to reach them the first time.');
    expect(appDa.doorTheirsExplainedNoName).toBe('Deres dør: det, de tager for, at en ny kontakt kan nå dem første gang.');
    expect(appDa.doorYoursExplained).toBe('Din dør: det, fremmede betaler for at nå dig første gang. Du bestemmer beløbet.');
  });

  it('neither the lines nor the card quote say "once", in either language', () => {
    expect(appEn.uiOnceToReachThemThen).toBe('the first time to reach them, then');
    expect(appDa.uiOnceToReachThemThen).toBe('første gang for at nå dem, derefter');
    for (const s of [appEn.doorTheirsExplained, appEn.doorYoursExplained, appEn.uiOnceToReachThemThen]) expect(s).not.toMatch(/\bonce\b/i);
    for (const s of [appDa.doorTheirsExplained, appDa.doorYoursExplained, appDa.uiOnceToReachThemThen]) expect(s).not.toMatch(/én gang|en gang/i);
  });
});
