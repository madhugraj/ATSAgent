/**
 * Coalesces per-id requests made in the same tick into one server call.
 * Components keep their own per-id React Query keys (so invalidation works as
 * before), but a page that renders ten of them makes one round trip, not ten.
 */
export function batchLoader<T>(
  fetchMany: (ids: string[]) => Promise<Record<string, T | null>>,
  maxBatch = 50,
) {
  let queue: { id: string; resolve: (v: T | null) => void; reject: (e: unknown) => void }[] = [];
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    const pending = queue;
    queue = [];
    for (let i = 0; i < pending.length; i += maxBatch) {
      const chunk = pending.slice(i, i + maxBatch);
      const ids = [...new Set(chunk.map((p) => p.id))];
      fetchMany(ids).then(
        (out) => chunk.forEach((p) => p.resolve(out[p.id] ?? null)),
        (err) => chunk.forEach((p) => p.reject(err)),
      );
    }
  };

  return (id: string) =>
    new Promise<T | null>((resolve, reject) => {
      queue.push({ id, resolve, reject });
      if (!scheduled) {
        scheduled = true;
        setTimeout(flush, 0);
      }
    });
}
