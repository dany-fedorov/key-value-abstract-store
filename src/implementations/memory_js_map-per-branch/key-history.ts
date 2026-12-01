/** Keeps older iterators stable without copying the live child map on each edit. */
export function createKeyHistory<K>(keys: Iterable<K>) {
  type Entry = { key: K; removedAt?: number };
  const entries: Entry[] = [];
  const present = new Map<K, Entry>();
  let revision = 0;

  function add(key: K): void {
    const entry: Entry = { key };
    entries.push(entry);
    present.set(key, entry);
  }
  for (const key of keys) add(key);

  return {
    add,
    remove(key: K) {
      const entry = present.get(key)!;
      entry.removedAt = ++revision;
      present.delete(key);
    },
    needsCompaction() {
      return entries.length - present.size > Math.max(64, present.size);
    },
    keys(): IterableIterator<K> {
      const end = entries.length;
      const at = revision;
      return (function* () {
        for (let index = 0; index < end; index++) {
          const entry = entries[index]!;
          if (entry.removedAt === undefined || entry.removedAt > at)
            yield entry.key;
        }
      })();
    },
  };
}
