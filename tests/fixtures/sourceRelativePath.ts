import { posix } from 'node:path';

// Resolve against the source root, never an ancestor that happens to be named src.
export const sourceRelativePath = (root: string, file: string): string =>
  posix.relative(root.replace(/\\/g, '/'), file.replace(/\\/g, '/'));
