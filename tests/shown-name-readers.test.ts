import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

/*
 * The owner's name for a contact is shown through one function, `petnameShownOf`: it puts the start
 * of the key beside a name two contacts share. Every other reader of `petnameOf` is listed here with
 * why it does not show the name as text: a condition, an input to edit, avatar letters, matching.
 */
const ALLOWED: [file: string, line: string, why: string][] = [
  ['src/control/state.ts', 'return petnameOf(id) || shownSelfName(id, peer ? peer.label : undefined) || t(', 'avatar letters (peerAvatarName)'],
  ['src/control/Shell.tsx', 'const ownNamed = others.filter((p) => petnameOf(p));', 'order only'],
  ['src/control/Shell.tsx', '...others.filter((p) => !petnameOf(p))]', 'order only'],
  ['src/control/Shell.tsx', 'const hubRow = (p: Peer) => isStarterHub(p) && !petnameOf(p.node_id);', 'condition'],
  ['src/control/Shell.tsx', 'const self = petnameOf(id) ? null : shownSelfName(id', 'condition'],
  ['src/control/Shell.tsx', '() => !hubRow(p) && !petnameOf(p.node_id) && selfNameClash(p.node_id, p.label)', 'condition'],
  ['src/control/Shell.tsx', "props.track.kind === 'peer' && props.peer && !petnameOf(props.track.id)", 'condition'],
  ['src/control/Shell.tsx', "{petnameOf(props.target) ? tr('doorTheirsExplained', who())", 'condition'],
  ['src/control/Shell.tsx', 'const known = petnameOf(id) ?? sentInviteName(props.ownId, id);', 'input to edit'],
  ['src/control/Shell.tsx', 'const openName = (i: OpenInvite) => petnameOf(i.invitee)', 'input to edit'],
  ['src/control/Shell.tsx', 'setInviterName(petnameOf(ask.peer)', 'input to edit'],
  ['src/control/Shell.tsx', '<Show when={!petnameOf(p.id)} fallback={<p data-meet-known>{petnameShownOf(p.id)}', 'condition'],
  ['src/control/Shell.tsx', '<Show when={!petnameOf(props.id)}>', 'condition'],
  ['src/control/PhoneChats.tsx', 'if (isStarterHub(p) && !petnameOf(p.node_id))', 'condition'],
  ['src/control/PhoneChats.tsx', 'warn: !petnameOf(p.node_id) && selfNameClash(p.node_id, p.label)', 'condition'],
  ['src/control/inviteJoin.ts', 'if (!petnameOf(key) && typed)', 'condition'],
  ['src/control/ContactPanel.tsx', "setDraft(untrack(() => petnameOf(key)) ?? '');", 'input to edit'],
  ['src/control/ContactPanel.tsx', 'setDraft(untrack(() => petnameOf(contactKey())) ?? draft());', 'input to edit'],
  ['src/control/CallSheetHead.tsx', 'initials: callInitials(petnameOf(peer!) ?? pet)', 'avatar letters'],
  ['src/control/ai.ts', 'const pet = petnameOf(p.node_id)?.toLowerCase();', 'matching a question'],
  ['src/control/selfName.ts', 'if (petnameOf(nodeId)) return null;', 'condition'],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

it('every reader of petnameOf outside petnames.ts is a listed non-display use', () => {
  const root = join(__dirname, '..');
  const found: string[] = [];
  const used = new Set<number>();
  for (const path of files(join(root, 'src'))) {
    const file = relative(root, path);
    if (file === 'src/control/petnames.ts') continue;
    readFileSync(path, 'utf8').split('\n').forEach((line, i) => {
      if (!line.includes('petnameOf(')) return;
      const hit = ALLOWED.findIndex(([f, text]) => f === file && line.includes(text));
      if (hit < 0) found.push(`${file}:${i + 1}: ${line.trim()}`);
      else used.add(hit);
    });
  }
  expect(found, 'show the name with petnameShownOf, or list the use here with why').toEqual([]);
  expect(ALLOWED.filter((_, i) => !used.has(i)).map(([f, text]) => `${f}: ${text}`), 'stale entries').toEqual([]);
});
