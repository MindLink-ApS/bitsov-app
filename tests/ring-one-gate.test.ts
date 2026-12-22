/**
 * Every way of placing a call (the header's confirm, Call again, a missed
 * call, a banner) goes through `ringCall`, which asks `ringRefusal` first.
 * A new caller of the engine's `place` outside it fails here.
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
    const gate = shell.slice(shell.indexOf('const ringCall = '), shell.indexOf('void calls.place('));
    expect(gate).toContain('ringRefusal(peer, q) !== null) return;');
    expect(gate).toContain('moneyBlocked()');
  });

  it('the contact budget and the spending window are both in the check', () => {
    const check = shell.slice(shell.indexOf('const ringRefusal = '), shell.indexOf('const ringCall = '));
    expect(check).toContain('ringBlockedByContactBudget(');
    expect(check).toContain('callDirect(peer, q)');
    expect(check).toContain('ringVelocityShort(');
  });

  it('the header confirm and Call again use it, and the redial card asks it before showing Ring', () => {
    expect(shell).toContain('placeCallByRing: (peer, media, quote) => ringCall(peer, media, quote),');
    expect(shell).toContain('callAgain={(peer, media, quote) => { if (callGate() === null) ringCall(peer, media, quote); }}');
    expect(shell).toContain('ringShort={(peer, quote) => ringRefusal(peer, quote)}');
  });
});
