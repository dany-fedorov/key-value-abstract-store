import type {
  AsyncTreeDriverWithGeneratedKeys,
  AsyncReadableTreeDriver,
  AsyncWritableTreeDriver,
  AsyncReadableTree,
  AsyncWritableTree,
  AsyncTreeWithGeneratedKeys,
  SyncTreeDriverWithGeneratedKeys,
  SyncReadableTreeDriver,
  SyncWritableTreeDriver,
  SyncReadableTree,
  SyncWritableTree,
  SyncTreeWithGeneratedKeys,
  TreeNodeInput,
  TreePath,
} from './types';

function driverCapabilities(driver: {
  inspect: unknown;
  keys: unknown;
  set?: unknown;
  delete?: unknown;
  push?: unknown;
}) {
  if (
    !('inspect' in driver) ||
    typeof driver.inspect !== 'function' ||
    !('keys' in driver) ||
    typeof driver.keys !== 'function'
  ) {
    throw new TypeError('A KVAS tree driver requires inspect and keys methods');
  }
  const hasSet = 'set' in driver;
  const hasDelete = 'delete' in driver;
  const hasPush = 'push' in driver;
  if (
    (hasSet || hasDelete) &&
    (!hasSet ||
      !hasDelete ||
      typeof driver.set !== 'function' ||
      typeof driver.delete !== 'function')
  ) {
    throw new TypeError(
      'A writable KVAS tree driver requires both set and delete methods',
    );
  }
  if (hasPush && (!hasSet || typeof driver.push !== 'function')) {
    throw new TypeError(
      'A KVAS tree driver with generated keys requires set, delete, and push methods',
    );
  }
  return { writable: hasSet, generatedKeys: hasPush };
}

/** Wraps an absolute-path synchronous driver in live, relative tree views. */
export function createSyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: SyncTreeDriverWithGeneratedKeys<Key, LeafValue, BranchMetadata>,
): SyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>;
export function createSyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: SyncWritableTreeDriver<Key, LeafValue, BranchMetadata>,
): SyncWritableTree<Key, LeafValue, BranchMetadata>;
export function createSyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: SyncReadableTreeDriver<Key, LeafValue, BranchMetadata>,
): SyncReadableTree<Key, LeafValue, BranchMetadata>;
export function createSyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: SyncReadableTreeDriver<Key, LeafValue, BranchMetadata>,
): SyncReadableTree<Key, LeafValue, BranchMetadata> {
  const capabilities = driverCapabilities(driver);
  function view(
    prefix: TreePath<Key>,
  ): SyncReadableTree<Key, LeafValue, BranchMetadata> {
    const absolute = (path: TreePath<Key>): TreePath<Key> => [
      ...prefix,
      ...path,
    ];
    const viewAt = (path: TreePath<Key>) => view(absolute(path));
    const inspectNode = (path: TreePath<Key> = []) =>
      driver.inspect(absolute(path));
    const childKeys = (path: TreePath<Key> = []) => driver.keys(absolute(path));
    const read = {
      viewPath: Object.freeze([...prefix]),
      viewAt,
      at: viewAt,
      inspectNode,
      inspect: inspectNode,
      childKeys,
      keys: childKeys,
    };
    if (!capabilities.writable) return read;

    const writer = driver as SyncWritableTreeDriver<
      Key,
      LeafValue,
      BranchMetadata
    >;
    const write = {
      ...read,
      set: (
        path: TreePath<Key>,
        node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
      ) => writer.set(absolute(path), node),
      delete: (path: TreePath<Key>) => writer.delete(absolute(path)),
    };
    if (!capabilities.generatedKeys) return write;

    const allocator = driver as SyncTreeDriverWithGeneratedKeys<
      Key,
      LeafValue,
      BranchMetadata
    >;
    const insertChildWithGeneratedKey = (
      path: TreePath<Key>,
      node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
    ) => allocator.push(absolute(path), node);
    const allocate = {
      ...write,
      insertChildWithGeneratedKey,
      push: insertChildWithGeneratedKey,
    };
    return allocate;
  }

  return view([]);
}

/** @deprecated Use createSyncTreeFromDriver. */
export const syncTree = createSyncTreeFromDriver;

/** Wraps an absolute-path asynchronous driver in live, relative tree views. */
export function createAsyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: AsyncTreeDriverWithGeneratedKeys<Key, LeafValue, BranchMetadata>,
): AsyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>;
export function createAsyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: AsyncWritableTreeDriver<Key, LeafValue, BranchMetadata>,
): AsyncWritableTree<Key, LeafValue, BranchMetadata>;
export function createAsyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: AsyncReadableTreeDriver<Key, LeafValue, BranchMetadata>,
): AsyncReadableTree<Key, LeafValue, BranchMetadata>;
export function createAsyncTreeFromDriver<Key, LeafValue, BranchMetadata>(
  driver: AsyncReadableTreeDriver<Key, LeafValue, BranchMetadata>,
): AsyncReadableTree<Key, LeafValue, BranchMetadata> {
  const capabilities = driverCapabilities(driver);
  function view(
    prefix: TreePath<Key>,
  ): AsyncReadableTree<Key, LeafValue, BranchMetadata> {
    const absolute = (path: TreePath<Key>): TreePath<Key> => [
      ...prefix,
      ...path,
    ];
    const viewAt = (path: TreePath<Key>) => view(absolute(path));
    const inspectNode = async (path: TreePath<Key> = []) =>
      driver.inspect(absolute(path));
    const childKeys = (path: TreePath<Key> = []): AsyncIterable<Key> => {
      const fullPath = absolute(path);
      return {
        async *[Symbol.asyncIterator]() {
          yield* driver.keys(fullPath);
        },
      };
    };
    const read = {
      viewPath: Object.freeze([...prefix]),
      viewAt,
      at: viewAt,
      inspectNode,
      inspect: inspectNode,
      childKeys,
      keys: childKeys,
    };
    if (!capabilities.writable) return read;

    const writer = driver as AsyncWritableTreeDriver<
      Key,
      LeafValue,
      BranchMetadata
    >;
    const write = {
      ...read,
      set: async (
        path: TreePath<Key>,
        node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
      ) => writer.set(absolute(path), node),
      delete: async (path: TreePath<Key>) => writer.delete(absolute(path)),
    };
    if (!capabilities.generatedKeys) return write;

    const allocator = driver as AsyncTreeDriverWithGeneratedKeys<
      Key,
      LeafValue,
      BranchMetadata
    >;
    const insertChildWithGeneratedKey = async (
      path: TreePath<Key>,
      node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
    ) => allocator.push(absolute(path), node);
    const allocate = {
      ...write,
      insertChildWithGeneratedKey,
      push: insertChildWithGeneratedKey,
    };
    return allocate;
  }

  return view([]);
}

/** @deprecated Use createAsyncTreeFromDriver. */
export const asyncTree = createAsyncTreeFromDriver;
