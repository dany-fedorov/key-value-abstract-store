/** An indexed max heap for branches with repeated generated-key allocation. */
export function createAllocationIndex<K>(
  initial: Iterable<K>,
  select: (maximum: K | null, candidate: K) => K | null,
) {
  const heap: K[] = [];
  const positions = new Map<K, number>();
  const greater = (left: K, right: K) => select(right, left) === left;

  function swap(left: number, right: number) {
    const key = heap[left]!;
    heap[left] = heap[right]!;
    heap[right] = key;
    positions.set(heap[left]!, left);
    positions.set(key, right);
  }

  function down(index: number) {
    while (index * 2 + 1 < heap.length) {
      let child = index * 2 + 1;
      if (child + 1 < heap.length && greater(heap[child + 1]!, heap[child]!))
        child++;
      if (!greater(heap[child]!, heap[index]!)) break;
      swap(index, child);
      index = child;
    }
  }

  function up(index: number) {
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (!greater(heap[index]!, heap[parent]!)) break;
      swap(index, parent);
      index = parent;
    }
    return index;
  }

  for (const key of initial) {
    if (select(null, key) !== null) {
      positions.set(key, heap.length);
      heap.push(key);
    }
  }
  for (let index = Math.floor(heap.length / 2) - 1; index >= 0; index--)
    down(index);

  return {
    maximum: () => heap[0] ?? null,
    add(key: K) {
      if (select(null, key) === null) return;
      positions.set(key, heap.length);
      heap.push(key);
      up(heap.length - 1);
    },
    remove(key: K) {
      const index = positions.get(key);
      if (index === undefined) return;
      positions.delete(key);
      const last = heap.pop()!;
      if (index < heap.length) {
        heap[index] = last;
        positions.set(last, index);
        down(up(index));
      }
    },
  };
}
