/** Tiny emitter behind onLayoutChange: the dock fires it, layout.ts subscribes. */
const listeners = new Set<() => void>();

export function emitLayoutChange(): void {
  for (const cb of [...listeners]) cb();
}

export function subscribeLayoutChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
