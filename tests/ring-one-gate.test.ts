/**
 * Every way of placing a call (the header's confirm, Call again, a missed
 * call, a banner) goes through `ringCall`, which asks `ringRefusal` first and
 * then the contact's budget: one gate before Ring that checks both the
 * contact budget and the box's spending window. A new caller of the engine's
 * `place` outside it fails here.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('one gate before Ring', () => {
  const shell = readFileSync('src/control/Shell.tsx', 'utf8');

  it('the engine’s place is called in one place only, after the Ring check', () => {
    const callers = files('src').flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(/\bcalls\.place\(|\.place\(\s*peer\b/g)].map(() => path));
    expect(callers).toEqual(['src/control/Shell.tsx']);
    const start = shell.indexOf('const ringCall = ');
    const end = shell.indexOf('return calls.place(peer, media, q, true, startedFrom ?? null);', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const gate = shell.slice(start, end);
    expect(gate).toContain('ringRefusal(peer, q) !== null) return;');
    expect(gate).toContain('moneyBlocked()');
    // A contact whose budget cannot hold the call never reaches place: Ring asks its one approval and returns.
    const contact = gate.slice(gate.indexOf('if (contactShortFor(peer, q)) {'));
    expect(gate).toContain('if (contactShortFor(peer, q)) {');
    expect(contact.slice(0, contact.indexOf('}') + 1)).toMatch(/return;\s*\}$/);
  });

  it('the contact budget and the spending window are both in the check', () => {
    const check = shell.slice(shell.indexOf('const ringRefusal = '), shell.indexOf('const ringCall = '));
    const refusal = check.slice(0, check.indexOf('const contactShortFor = '));
    // The spending window: the call at the box's limit against the 10-minute window and what is
    // left of the approval (`callFit`), then the node's velocity breaker.
    expect(refusal).toContain('callFit(q, limit, grant, budget()?.spend_bounds, now, callDirect(peer, q), contactUntil(peer, q))');
    expect(refusal).toContain('ringVelocityShort(');
    // The contact budget, on the same route: short asks one approval; asked once already on the
    // same approval, the refusal says when (`contactUntil`), so Ring never loops.
    const short = check.slice(check.indexOf('const contactShortFor = '));
    expect(short).toContain('ringBudgetShort(shownCallGrant(), peer, q, callLimitMinutes(), Date.now(), callDirect(peer, q))');
    expect(short).toContain('contactShortFor(peer, q) ? grant.expires_at_ms : null');
  });

  it('the header confirm and Call again use it, and the redial card asks it before showing Ring', () => {
    expect(shell).toContain('placeCallByRing: (peer, media, quote, startedFrom) => ringCall(peer, media, quote, startedFrom),');
    expect(shell).toContain('callAgain={(peer, media, quote) => { if (callGate() === null) ringCall(peer, media, quote); }}');
    expect(shell).toContain('ringShort={(peer, quote) => ringRefusal(peer, quote)}');
  });
});
