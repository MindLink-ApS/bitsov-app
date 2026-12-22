/**
 * What the host does with the box a page names in a spending or signing command: none is refused.
 * Returns the command's own arguments without it, so a test reads what the command asks for.
 */
export function pageBox<T>(args: T): T {
  if (args === null || typeof args !== 'object' || !('box_id' in args || 'boxId' in args)) return args;
  const { box_id, boxId, ...own } = args as Record<string, unknown>;
  if (!/^[0-9a-f]{64,66}$/i.test(String(box_id ?? boxId))) throw new Error(`no box named: ${String(box_id ?? boxId)}`);
  return own as T;
}
