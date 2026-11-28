import type {
  AsyncAllocatingDriver,
  AsyncAllocatingTree,
  AsyncReadDriver,
  AsyncReadTree,
  AsyncWriteDriver,
  AsyncTree,
  Input,
  Path,
  SyncAllocatingDriver,
  SyncAllocatingTree,
  SyncReadDriver,
  SyncReadTree,
  SyncWriteDriver,
  SyncTree,
} from './types';

export function syncTree<K, L, B>(
  driver: SyncAllocatingDriver<K, L, B>,
): SyncAllocatingTree<K, L, B>;
export function syncTree<K, L, B>(
  driver: SyncWriteDriver<K, L, B>,
): SyncTree<K, L, B>;
export function syncTree<K, L, B>(
  driver: SyncReadDriver<K, L, B>,
): SyncReadTree<K, L, B>;
export function syncTree<K, L, B>(
  driver: SyncReadDriver<K, L, B>,
): SyncReadTree<K, L, B> {
  function view(prefix: Path<K>): SyncReadTree<K, L, B> {
    const absolute = (path: Path<K>): Path<K> => [...prefix, ...path];
    const read = {
      at: (path: Path<K>) => view(absolute(path)),
      inspect: (path: Path<K>) => driver.inspect(absolute(path)),
      keys: (path: Path<K>) => driver.keys(absolute(path)),
    };
    if (!('set' in driver && 'delete' in driver)) return read;

    const writer = driver as SyncWriteDriver<K, L, B>;
    const write = {
      ...read,
      set: (path: Path<K>, node: Input<K, L, B>) =>
        writer.set(absolute(path), node),
      delete: (path: Path<K>) => writer.delete(absolute(path)),
    };
    if (!('push' in driver)) return write;

    const allocator = driver as SyncAllocatingDriver<K, L, B>;
    const allocate = {
      ...write,
      push: (path: Path<K>, node: Input<K, L, B>) =>
        allocator.push(absolute(path), node),
    };
    return allocate;
  }

  return view([]);
}

export function asyncTree<K, L, B>(
  driver: AsyncAllocatingDriver<K, L, B>,
): AsyncAllocatingTree<K, L, B>;
export function asyncTree<K, L, B>(
  driver: AsyncWriteDriver<K, L, B>,
): AsyncTree<K, L, B>;
export function asyncTree<K, L, B>(
  driver: AsyncReadDriver<K, L, B>,
): AsyncReadTree<K, L, B>;
export function asyncTree<K, L, B>(
  driver: AsyncReadDriver<K, L, B>,
): AsyncReadTree<K, L, B> {
  function view(prefix: Path<K>): AsyncReadTree<K, L, B> {
    const absolute = (path: Path<K>): Path<K> => [...prefix, ...path];
    const read = {
      at: (path: Path<K>) => view(absolute(path)),
      inspect: async (path: Path<K>) => driver.inspect(absolute(path)),
      keys(path: Path<K>): AsyncIterable<K> {
        const fullPath = absolute(path);
        return {
          async *[Symbol.asyncIterator]() {
            yield* driver.keys(fullPath);
          },
        };
      },
    };
    if (!('set' in driver && 'delete' in driver)) return read;

    const writer = driver as AsyncWriteDriver<K, L, B>;
    const write = {
      ...read,
      set: async (path: Path<K>, node: Input<K, L, B>) =>
        writer.set(absolute(path), node),
      delete: async (path: Path<K>) => writer.delete(absolute(path)),
    };
    if (!('push' in driver)) return write;

    const allocator = driver as AsyncAllocatingDriver<K, L, B>;
    const allocate = {
      ...write,
      push: async (path: Path<K>, node: Input<K, L, B>) =>
        allocator.push(absolute(path), node),
    };
    return allocate;
  }

  return view([]);
}
