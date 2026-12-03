const reconnecting = new Set<symbol>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function markReconnecting(id: symbol): void {
  if (reconnecting.has(id)) return;
  reconnecting.add(id);
  notify();
}

export function markSettled(id: symbol): void {
  if (!reconnecting.delete(id)) return;
  notify();
}

export function isReconnecting(): boolean {
  return reconnecting.size > 0;
}

export function onConnectionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
