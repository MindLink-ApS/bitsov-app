// The host refuses a spending or signing command that is not meant for the active box. These are the
// same commands on both sides, each with the box id under the name its handler takes.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostSource, type Source } from '../src/control/source';
import { hostText } from '../src/control/hostCopy';
import { checkFacts, provenUnpaid, sendFacts } from '../src/control/paymentOutcome';
import { setLanguagePref } from '../src/i18n';

const rust = readFileSync('src-tauri/src/app.rs', 'utf8');
const ts = readFileSync('src/control/source.ts', 'utf8');
const forOneBox = [...rust.split('const FOR_ONE_BOX: &[&str] = &[')[1].split('];')[0].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
const BOX = 'a'.repeat(64);
afterEach(() => { vi.unstubAllGlobals(); setLanguagePref('en'); });

describe('spending and signing commands name their box', () => {
  it('the page names a box in exactly the commands the host checks', () => {
    expect(forOneBox.length).toBeGreaterThan(30);
    const named = [...ts.matchAll(/onBox(?:Camel)?<[^\n(]*>\('([a-z_]+)'/g)].map((m) => m[1]);
    expect([...new Set(named)].sort()).toEqual([...forOneBox].sort());
    for (const command of forOneBox) expect(ts, command).not.toMatch(new RegExp(`invoke<[^\\n(]*>\\('${command}'`));
  });

  it.each(forOneBox)('%s: the id is under the name its handler reads', (command) => {
    const handler = rust.match(new RegExp(`#\\[tauri::command([^\\]]*)\\]\\n(?:#\\[[^\\n]*\\n)*async fn ${command}\\(`));
    expect(handler, command).not.toBeNull();
    expect(ts).toMatch(new RegExp(`${handler![1].includes('snake_case') ? 'onBox' : 'onBoxCamel'}<[^\\n(]*>\\('${command}'`));
  });

  it('a send carries the box of the page, and none when the page has none', async () => {
    const said: [string, Record<string, unknown>][] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args: Record<string, unknown>) => { said.push([command, args]); return null; } });
    const at = hostSource.forBox!(BOX) as Source;
    await at.send('b'.repeat(64), false, 'hi', 1000);
    await at.approvalApprove('op', 'message');
    await at.peers();
    await hostSource.pay('lnbc1', 1000, 2000);
    expect(said.map(([command, args]) => [command, args?.box_id, args?.boxId])).toEqual([
      ['message_send', BOX, undefined], ['owner_approval_approve', undefined, BOX], ['peers_list', undefined, undefined], ['payment_pay', null, undefined]]);
  });

  it('the refusal is proven unpaid for a send, says nothing about a pending check, and reads in Danish', () => {
    expect(provenUnpaid('other_box')).toBe(true);
    expect(sendFacts('other_box')).toEqual({ paymentKnown: true, fenceCleared: true });
    expect(checkFacts({ ok: false, error: { code: 'other_box' } })).toEqual({ paymentKnown: false, fenceCleared: false });
    setLanguagePref('da');
    expect(hostText('This was for another box. Nothing was sent or paid.')).toBe('Det var til en anden boks. Intet blev sendt eller betalt.');
  });
});
