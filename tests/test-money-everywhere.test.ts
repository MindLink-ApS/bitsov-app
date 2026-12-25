/**
 * Every amount of money the app draws either has the test-money mark on screen with it, or stands in
 * the list below with the reason why not. The mark has one source, `TestMoneyMark` in testMoney.tsx.
 *
 * "With it" is read from the code: the mark is a direct part of something the amount is also in, so it
 * is there whenever the amount is. One behind a condition of its own does not count: that is how the
 * amount of a pasted invoice once stood without it, beside a field that had it.
 *
 * A new amount without the mark makes a count go up and fails here: give it the mark, or raise the
 * count and check that the reason still holds.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript-api';
import { expect, it } from 'vitest';

/** What writes an amount, by its own name or the one it is imported under. */
const DRAWS = new Set(['amount', 'sats', 'btc', 'exactAmount', 'exactSats', 'estimatedSats', 'shownTotal', 'shownTotalFigure', 'paidAmount', 'feeCeiling', 'approvalSats', 'termLines']);
/** Components that always draw the mark themselves. */
const MARKS = new Set(['TestMoneyMark', 'AmountField']);

const PRICE = 'the price of one message, its postage, not money moved: a mark on every bubble and button would say nothing more';
const DOOR = 'what reaching a person costs, a price; the payment itself is marked on its card and in history';
const LIMIT = 'a limit or a status line, not money moved; the approval it leads to and the budget page have the mark';
const FIGURES = 'the page of technical readings of the box: flows and limits it reports, nothing to pay or receive there';
const WORDS = 'builds a sentence, a label or a tooltip; the card that shows it is judged where it is drawn';
const INSIDE = 'drawn inside a card that has the mark (the call card shows it whenever it says what a call cost)';
const AWAY = 'the box does not answer, so its network is not known: neither claim is made, and nothing can be paid there';
const EXEMPT: Record<string, [number, string]> = {
  'control/AiTrack.tsx fig': [1, WORDS],
  'control/BodyPanel.tsx Bars': [2, FIGURES],
  'control/BodyPanel.tsx MembraneLine': [4, FIGURES],
  'control/BodyPanel.tsx MembraneOrgan': [3, FIGURES],
  'control/BodyPanel.tsx SetpointBar': [2, FIGURES],
  'control/BodyPanel.tsx SetpointsOrgan': [7, FIGURES],
  'control/BodyPanel.tsx minus': [2, WORDS],
  'control/BodyPanel.tsx plus': [2, WORDS],
  'control/CallRepairs.tsx CallRepairs': [1, WORDS],
  'control/Discover.tsx FrontDoorCardView': [2, DOOR],
  'control/ExactAmount.tsx AmountWithExact': [2, WORDS],
  'control/PhoneWallet.tsx NotDone': [2, INSIDE],
  'control/PhoneWallet.tsx RecentMoney': [1, INSIDE],
  'control/PhoneWallet.tsx StoredWallet': [2, AWAY],
  'control/PhoneWallet.tsx WalletFigure': [1, INSIDE],
  'control/WalletPage.tsx ActivityAmount': [1, INSIDE],
  'control/Porch.tsx PorchPanel': [1, WORDS],
  'control/RequestCards.tsx OwnText': [1, WORDS],
  'control/RequestCards.tsx RequestCard': [3, INSIDE],
  'control/RoomPanel.tsx RoomThread': [3, WORDS],
  'control/RoomPanel.tsx legOutcome': [2, WORDS],
  'control/RoomPanel.tsx roomCostCopy': [2, WORDS],
  'control/SettledPayment.tsx SettledPayment': [2, INSIDE],
  'control/Shell.tsx AmountField': [2, WORDS],
  'control/Shell.tsx ArtifactView': [5, PRICE],
  'control/HelpPage.tsx lostCapText': [1, LIMIT],
  'control/Shell.tsx BudgetBar': [14, LIMIT],
  // The buttons' own words and tooltips, Call back's spoken price among them; the question they open has the mark.
  'control/Shell.tsx CallButtons': [18, PRICE],
  'control/Shell.tsx CallMinutesLine': [20, INSIDE],
  'control/Shell.tsx CallPanel': [13, INSIDE],
  'control/Shell.tsx Composer': [42, PRICE],
  'control/Shell.tsx ControlCenter': [2, WORDS],
  'control/Shell.tsx Conversation': [6, DOOR],
  'control/Shell.tsx DoorView': [2, DOOR],
  'control/Shell.tsx InCallPay': [2, WORDS],
  'control/Shell.tsx MeetingPanel': [1, WORDS],
  'control/Shell.tsx MessageView': [8, PRICE],
  'control/Shell.tsx BubbleTime': [1, PRICE],
  'control/Shell.tsx MinutesConsent': [4, INSIDE],
  'control/Shell.tsx NewTrack': [8, DOOR],
  'control/Shell.tsx UndeliveredView': [1, WORDS],
  'control/Shell.tsx opStateText': [1, WORDS],
  'control/Shell.tsx satsText': [1, WORDS],
  'control/WalletPage.tsx AmountInput': [2, WORDS],
  'control/WalletPage.tsx SendView': [1, WORDS],
  'control/callWait.tsx ringingCancelMax': [1, WORDS],
  'control/ringBudget.tsx ringBudgetText': [2, WORDS],
};

const tagOf = (n: ts.Node) => (ts.isJsxElement(n) ? n.openingElement.tagName : ts.isJsxSelfClosingElement(n) ? n.tagName : null)?.getText() ?? '';
/** The mark as a direct part of `n`: through plain elements only, never through a condition, a list or another component. */
function hasMark(n: ts.JsxElement | ts.JsxFragment): boolean {
  return n.children.some((c) => (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) && MARKS.has(tagOf(c))
    || ts.isJsxFragment(c) && hasMark(c) || ts.isJsxElement(c) && /^[a-z]/.test(tagOf(c)) && tagOf(c) !== 'details' && hasMark(c));
}

/** `file component` and the line of each amount drawn there without the mark. */
export function unmarked(file: string, source: string): Record<string, number[]> {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = new Set<string>(['AmountWithExact']);
  for (const s of ast.statements) if (ts.isImportDeclaration(s) && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings))
    for (const e of s.importClause.namedBindings.elements) if (DRAWS.has((e.propertyName ?? e.name).text)) names.add(e.name.text);
  const found: Record<string, number[]> = {};
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && names.has(n.expression.text) || ts.isJsxSelfClosingElement(n) && names.has(tagOf(n))) {
      let owner = '(module)', marked = false;
      for (let p: ts.Node = n; p.parent; p = p.parent) {
        if ((ts.isJsxElement(p) || ts.isJsxFragment(p)) && hasMark(p)) marked = true;
        if (p.parent === ast) owner = ts.isFunctionDeclaration(p) ? p.name!.text : ts.isVariableStatement(p) ? p.declarationList.declarations[0].name.getText() : owner;
      }
      if (!marked) (found[`${file} ${owner}`] ??= []).push(ast.getLineAndCharacterOfPosition(n.getStart()).line + 1);
    }
    ts.forEachChild(n, visit);
  };
  visit(ast);
  return found;
}
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : []; });

it('no amount is drawn without the test-money mark unless the list says why', () => {
  const all = Object.assign({}, ...files('src').map((f) => unmarked(f.slice(4), readFileSync(f, 'utf8')))) as Record<string, number[]>;
  const over = Object.entries(all).filter(([k, lines]) => lines.length > (EXEMPT[k]?.[0] ?? 0)).map(([k, lines]) => `${k}: ${lines.length} without the mark, ${EXEMPT[k]?.[0] ?? 0} listed (lines ${lines.join(', ')})`);
  expect(over).toEqual([]);
  // A component that is gone, or now has the mark everywhere, leaves the list.
  expect(Object.keys(EXEMPT).filter((k) => !all[k])).toEqual([]);
});

it('sees an amount beside a mark that is behind a condition, and one with no mark at all', () => {
  const head = "import { amount as fmtAmount } from './format';\n";
  const lines = (body: string) => Object.values(unmarked('x.tsx', `${head}function Card() { return ${body}; }`)).flat().length;
  expect(lines('<div><span>{fmtAmount(1)}</span></div>')).toBe(1);
  expect(lines('<div><Show when={a()} fallback={<AmountField />}><span>{fmtAmount(1)}</span></Show></div>')).toBe(1);
  expect(lines('<div><Show when={a()}><TestMoneyMark /></Show><span>{fmtAmount(1)}</span></div>')).toBe(1);
  expect(lines('<div><Show when={a()}><b>{fmtAmount(1)}</b></Show><p>x <TestMoneyMark /></p></div>')).toBe(0);
  expect(lines('<><TestMoneyMark /><AmountWithExact msat={1} round="up" /></>')).toBe(0);
});
