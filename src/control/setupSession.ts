import { createSignal } from 'solid-js';

// In-memory only (this app session, never persisted): the node id whose local
// owner ceremony completed on this Mac.
const [completedNodeId, setCompletedNodeId] = createSignal<string | null>(null);

export function markLocalSetupCompleted(nodeId: string): void {
  const normalized = nodeId.trim().toLowerCase();
  if (!normalized) return;
  setCompletedNodeId(normalized);
}

export function localSetupCompletedFor(nodeId: string): boolean {
  const marked = completedNodeId();
  const normalized = nodeId.trim().toLowerCase();
  return marked !== null && normalized !== '' && marked === normalized;
}

export function resetLocalSetupCompletedForTests(): void {
  setCompletedNodeId(null);
}
