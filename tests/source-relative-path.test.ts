import { expect, it } from 'vitest';
import { sourceRelativePath } from './fixtures/sourceRelativePath';

it.each([
  ['/checkout/app/src', '/checkout/app/src/control/Shell.tsx'],
  ['/checkout/src/app/src', '/checkout/src/app/src/control/Shell.tsx'],
  ['C:\\checkout\\src\\app\\src', 'C:\\checkout\\src\\app\\src\\control\\Shell.tsx'],
])('keeps the exact source-relative call site under %s', (root, file) => {
  expect(sourceRelativePath(root, file)).toBe('control/Shell.tsx');
});
