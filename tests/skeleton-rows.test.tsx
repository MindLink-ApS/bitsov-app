import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { DelayedSkeletonRows } from '../src/control/DelayedSpinner';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); });

it('shows nothing for a fast load, then three decorative rows with one Loading status', async () => {
  vi.useFakeTimers();
  const root = document.createElement('div'); document.body.append(root);
  dispose = render(() => <DelayedSkeletonRows />, root);
  expect(root.querySelector('[data-skeleton-rows]')).toBeNull();
  await vi.advanceTimersByTimeAsync(600);
  const rows = root.querySelector('[data-skeleton-rows]')!;
  expect(rows.getAttribute('role')).toBe('status');
  expect(rows.getAttribute('aria-label')).toBe('Loading');
  expect(rows.querySelectorAll('.skeleton-row')).toHaveLength(3);
  expect([...rows.querySelectorAll('.skeleton-row')].every((r) => r.getAttribute('aria-hidden') === 'true')).toBe(true);
  expect(rows.textContent).toBe('');
});
