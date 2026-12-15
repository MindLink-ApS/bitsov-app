import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appDa, appEn } from '../src/appCopy';
import { controlEn } from '../src/controlCopy';

// D7's words for what a door is. Never "once": someone who reconnects can be asked to pay again.
describe('the door, said in plain words', () => {
  it('their door and your door read as D7 ruled, in English and Danish', () => {
    expect(appEn.doorTheirsExplained).toBe('Their door: what {0} charges a new contact to reach them the first time.');
    expect(appDa.doorTheirsExplained).toBe('Deres dør: det, {0} tager for, at en ny kontakt kan nå dem første gang.');
    expect(appEn.doorYoursExplained).toBe('Your door: what each message to you costs the sender. You set it.');
    expect(appEn.doorTheirsExplainedNoName).toBe('Their door: what they charge a new contact to reach them the first time.');
    expect(appDa.doorTheirsExplainedNoName).toBe('Deres dør: det, de tager for, at en ny kontakt kan nå dem første gang.');
    expect(appDa.doorYoursExplained).toBe('Din dør: det, hver besked til dig koster afsenderen. Du bestemmer beløbet.');
  });

  it('neither the lines nor the card quote say "once", in either language', () => {
    expect(appEn.uiOnceToReachThemThen).toBe('the first time to reach them, then');
    expect(appDa.uiOnceToReachThemThen).toBe('første gang for at nå dem, derefter');
    for (const s of [appEn.doorTheirsExplained, appEn.doorYoursExplained, appEn.uiOnceToReachThemThen]) expect(s).not.toMatch(/\bonce\b/i);
    for (const s of [appDa.doorTheirsExplained, appDa.doorYoursExplained, appDa.uiOnceToReachThemThen]) expect(s).not.toMatch(/én gang|en gang/i);
  });

  // Your own door line sits under "Door open at N sats a message", a figure read
  // from price_quote own_msat: the price of each message (types.ts). So the line
  // explains a per-message price, never a first-time one.
  it('your door line explains the per-message figure it sits under', () => {
    expect(controlEn.caAMessage).toBe('a message');
    expect(appEn.doorYoursExplained).toMatch(/each message/);
    expect(appEn.doorYoursExplained).not.toMatch(/first time/);
    expect(appDa.doorYoursExplained).toMatch(/hver besked/);
    expect(appDa.doorYoursExplained).not.toMatch(/første gang/);
    const panel = readFileSync(join(__dirname, '../src/control/BodyPanel.tsx'), 'utf8');
    const figure = panel.indexOf("tr('caAMessage')");
    const line = panel.indexOf("tr('doorYoursExplained')");
    expect(figure).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(figure);
    expect(panel.slice(figure, line)).toContain('</p>');
    const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
    expect(shell).toContain('setDoor({ msat: q.own_msat');
  });
});
