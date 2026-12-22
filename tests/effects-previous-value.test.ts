// Solid's `on(source, run, { defer: true })` forgets the source's first value: at the first change `run` is
// told there was none before. So an effect that compares with the value before must not defer. Without it
// the first run gets `undefined`, which is where it does nothing.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript-api';
import { createComputed, createRoot, createSignal, on } from 'solid-js';
import { expect, it } from 'vitest';

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(p) ? [p] : []; });

function deferred(file: string, source: string): string[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText() === 'on' && n.arguments.length === 3) {
      const [, run, options] = n.arguments;
      if ((ts.isArrowFunction(run) || ts.isFunctionExpression(run)) && run.parameters.length > 1 && /defer:\s*true/.test(options.getText()))
        found.push(`${file}:${ast.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(ast);
  return found;
}

it('no effect that reads the value before is deferred', () => {
  expect(files('src').flatMap((f) => deferred(f, readFileSync(f, 'utf8')))).toEqual([]);
});

it('the reason: a deferred one is not told its first value', () => {
  const seen: unknown[] = [];
  createRoot((dispose) => {
    const [value, setValue] = createSignal('a');
    createComputed(on(value, (_now, before) => { seen.push(before); }, { defer: true }));
    setValue('b'); setValue('c');
    dispose();
  });
  expect(seen).toEqual([undefined, 'b']);
  expect(deferred('x.ts', 'on(a, (now, before) => f(now, before), { defer: true }); on(a, (now) => f(now), { defer: true }); on(a, (n, b) => f(n, b));')).toEqual(['x.ts:1']);
});
