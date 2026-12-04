type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();

export function notifyAttemptEvent(componentId: string): void {
  const set = listeners.get(componentId);
  if (set === undefined) return;
  for (const listener of set) {
    try {
      listener();
    } catch {}
  }
}

export function onAttemptEvent(
  componentId: string,
  listener: Listener,
): () => void {
  let set = listeners.get(componentId);
  if (set === undefined) {
    set = new Set();
    listeners.set(componentId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(componentId);
  };
}
