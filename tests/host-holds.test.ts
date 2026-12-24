import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { HOST_DELIVERED_BY_BOX, HOST_HOLDS } from '../src/control/hostCopy';

// The page tells a hold's refusal and the box's own delivery by the host's words: they must stay the host's.
it('the hold refusals and the delivered word are the host’s own sentences', () => {
  const journal = readFileSync('src-tauri/src/spend_journal.rs', 'utf8');
  for (const held of HOST_HOLDS) expect(journal).toContain(`"${held}"`);
  expect(readFileSync('src-tauri/src/app.rs', 'utf8')).toContain(`"${HOST_DELIVERED_BY_BOX}"`);
});
