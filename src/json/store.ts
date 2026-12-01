import { asyncTree, syncTree } from '../tree/scope';
import { RootReplacementError } from '../tree/errors';
import type {
  AsyncAllocatingDriver,
  AsyncAllocatingTree,
  AsyncTreeWithGeneratedKeys,
  SyncAllocatingDriver,
  SyncAllocatingTree,
  SyncTreeWithGeneratedKeys,
  NodeInspection,
} from '../tree/types';
import { decodeJson, encodeJson } from './codec';
import { checkJsonPath, resolveJsonStoreLimits } from './limits';
import type { JsonStoreLimits } from './limits';
import type {
  JsonBranch,
  JsonBranchMetadata,
  JsonKey,
  JsonInput,
  JsonPath,
  JsonNode,
  JsonPrimitive,
  JsonValue,
} from './types';

/** Synchronous JSON operations. Individual writes are atomic, and a sequence of calls can race.
 * @deprecated Use SyncJsonStoreView for the named API.
 */
export interface SyncJsonStore {
  readonly tree: SyncAllocatingTree<JsonKey, JsonPrimitive, JsonBranch>;
  /** @deprecated Use viewAt. */
  at(path: JsonPath): SyncJsonStore;
  /** @deprecated Use readSnapshot. */
  get(path: JsonPath): JsonValue | undefined;
  /** Copies and stores value, creating missing parents. Throws at the absolute root. */
  set(path: JsonPath, value: JsonInput): void;
  /** Removes a subtree. An array index leaves a hole. The absolute root returns false. */
  delete(path: JsonPath): boolean;
  /** @deprecated Use insertChildWithGeneratedKey. */
  push(path: JsonPath, value: JsonInput): JsonKey;
}

/** A synchronous JSON document view with named reads and key generation. */
export interface SyncJsonStoreView extends SyncJsonStore {
  readonly tree: SyncTreeWithGeneratedKeys<JsonKey, JsonPrimitive, JsonBranch>;
  /** Absolute path of this live view, with an empty path at the document root. */
  readonly viewPath: JsonPath;
  /** Creates a live nested view without checking existence or performing I/O. */
  viewAt(path: JsonPath): SyncJsonStoreView;
  /** @deprecated Use viewAt. */
  at(path: JsonPath): SyncJsonStoreView;
  /** Reads a detached subtree. Absence yields undefined and stored null stays null.
   * @throws TreePathError for a segment incompatible with its container.
   */
  readSnapshot(path?: JsonPath): JsonValue | undefined;
  /** Inspects a node without materializing its descendants in the result. Backend costs vary.
   * @throws TreePathError for a segment incompatible with its container.
   */
  inspectNode(
    path?: JsonPath,
  ): NodeInspection<JsonPrimitive, JsonBranchMetadata>;
  /** Iterates immediate present keys in unspecified order.
   * @throws TreePathError when the selected node is a leaf or a segment is incompatible.
   */
  childKeys(path?: JsonPath): Iterable<JsonKey>;
  /** Inserts one child and returns its key. Missing JSON containers become arrays. */
  insertChildWithGeneratedKey(parentPath: JsonPath, value: JsonInput): JsonKey;
}

/** Driver for one JSON document. Paths are absolute. Reads distinguish absence from
 * null and preserve array length and holes. Each set/delete/push is atomic,
 * including parent creation and key allocation. Enforce the handle's limits and
 * scalar policy for callers using the JSON view or its underlying tree. */
export interface SyncJsonDriver
  extends SyncAllocatingDriver<JsonKey, JsonPrimitive, JsonBranch> {
  readSubtree(path: JsonPath): JsonNode | undefined;
}

export function syncJsonView(
  driver: SyncJsonDriver,
  options?: JsonStoreLimits,
): SyncJsonStoreView {
  const limits = resolveJsonStoreLimits(options);
  function view(
    tree: SyncJsonStoreView['tree'],
    prefix: JsonPath,
  ): SyncJsonStoreView {
    const viewAt = (path: JsonPath) => {
      const relative = [...path];
      return view(tree.at(relative), [...prefix, ...relative]);
    };
    const readSnapshot = (path: JsonPath = []) => {
      const node = driver.readSubtree([...prefix, ...path]);
      return node === undefined ? undefined : decodeJson(node);
    };
    const insertChildWithGeneratedKey = (
      parentPath: JsonPath,
      value: JsonInput,
    ) => {
      const absolute = [...prefix, ...parentPath];
      checkJsonPath(absolute, limits);
      return driver.push(
        absolute,
        encodeJson(value, limits, absolute.length + 1),
      );
    };
    return {
      tree,
      viewPath: Object.freeze([...prefix]),
      viewAt,
      at: viewAt,
      readSnapshot,
      get: readSnapshot,
      inspectNode: (path = []) => tree.inspect(path),
      childKeys: (path = []) => tree.keys(path),
      insertChildWithGeneratedKey,
      push: insertChildWithGeneratedKey,
      set(path, value) {
        const absolute = [...prefix, ...path];
        if (!absolute.length) throw new RootReplacementError();
        checkJsonPath(absolute, limits);
        return driver.set(absolute, encodeJson(value, limits, absolute.length));
      },
      delete(path) {
        return driver.delete([...prefix, ...path]);
      },
    };
  }
  return view(syncTree(driver), []);
}

/** Promise-based JSON operations. Individual writes are atomic, and a sequence of calls can race.
 * @deprecated Use AsyncJsonStoreView for the named API.
 */
export interface AsyncJsonStore {
  readonly tree: AsyncAllocatingTree<JsonKey, JsonPrimitive, JsonBranch>;
  /** @deprecated Use viewAt. */
  at(path: JsonPath): AsyncJsonStore;
  /** @deprecated Use readSnapshot. */
  get(path: JsonPath): Promise<JsonValue | undefined>;
  /** Copies and stores value, creating missing parents. Rejects at the absolute root. */
  set(path: JsonPath, value: JsonInput): Promise<void>;
  /** Removes a subtree. An array index leaves a hole. The absolute root returns false. */
  delete(path: JsonPath): Promise<boolean>;
  /** @deprecated Use insertChildWithGeneratedKey. */
  push(path: JsonPath, value: JsonInput): Promise<JsonKey>;
}

/** A promise-based JSON document view with named reads and key generation. */
export interface AsyncJsonStoreView extends AsyncJsonStore {
  readonly tree: AsyncTreeWithGeneratedKeys<JsonKey, JsonPrimitive, JsonBranch>;
  /** Absolute path of this live view, with an empty path at the document root. */
  readonly viewPath: JsonPath;
  /** Creates a live nested view without checking existence or performing I/O. */
  viewAt(path: JsonPath): AsyncJsonStoreView;
  /** @deprecated Use viewAt. */
  at(path: JsonPath): AsyncJsonStoreView;
  /** Reads a detached subtree. Absence yields undefined and stored null stays null.
   * @throws TreePathError for a segment incompatible with its container.
   */
  readSnapshot(path?: JsonPath): Promise<JsonValue | undefined>;
  /** Inspects a node without materializing its descendants in the result. Backend costs vary.
   * @throws TreePathError for a segment incompatible with its container.
   */
  inspectNode(
    path?: JsonPath,
  ): Promise<NodeInspection<JsonPrimitive, JsonBranchMetadata>>;
  /** Iterates immediate present keys in unspecified order.
   * @throws TreePathError when the selected node is a leaf or a segment is incompatible.
   */
  childKeys(path?: JsonPath): AsyncIterable<JsonKey>;
  /** Inserts one child and returns its key. Missing JSON containers become arrays. */
  insertChildWithGeneratedKey(
    parentPath: JsonPath,
    value: JsonInput,
  ): Promise<JsonKey>;
}

/** Driver for one JSON document. Paths are absolute. Reads distinguish absence from
 * null and preserve array length and holes. Each set/delete/push is atomic,
 * including parent creation and key allocation. Enforce the handle's limits and
 * scalar policy for callers using the JSON view or its underlying tree. */
export interface AsyncJsonDriver
  extends AsyncAllocatingDriver<JsonKey, JsonPrimitive, JsonBranch> {
  readSubtree(path: JsonPath): Promise<JsonNode | undefined>;
  /** Optionally reject a saturated write queue before encoding a value. */
  checkWriteCapacity?(): void;
}

export function asyncJsonView(
  driver: AsyncJsonDriver,
  options?: JsonStoreLimits,
): AsyncJsonStoreView {
  const limits = resolveJsonStoreLimits(options);
  function view(
    tree: AsyncJsonStoreView['tree'],
    prefix: JsonPath,
  ): AsyncJsonStoreView {
    const viewAt = (path: JsonPath) => {
      const relative = [...path];
      return view(tree.at(relative), [...prefix, ...relative]);
    };
    const readSnapshot = async (path: JsonPath = []) => {
      const node = await driver.readSubtree([...prefix, ...path]);
      return node === undefined ? undefined : decodeJson(node);
    };
    const insertChildWithGeneratedKey = async (
      parentPath: JsonPath,
      value: JsonInput,
    ) => {
      const absolute = [...prefix, ...parentPath];
      checkJsonPath(absolute, limits);
      driver.checkWriteCapacity?.();
      return driver.push(
        absolute,
        encodeJson(value, limits, absolute.length + 1),
      );
    };
    return {
      tree,
      viewPath: Object.freeze([...prefix]),
      viewAt,
      at: viewAt,
      readSnapshot,
      get: readSnapshot,
      inspectNode: (path = []) => tree.inspect(path),
      childKeys: (path = []) => tree.keys(path),
      insertChildWithGeneratedKey,
      push: insertChildWithGeneratedKey,
      async set(path, value) {
        const absolute = [...prefix, ...path];
        if (!absolute.length) throw new RootReplacementError();
        checkJsonPath(absolute, limits);
        driver.checkWriteCapacity?.();
        return driver.set(absolute, encodeJson(value, limits, absolute.length));
      },
      async delete(path) {
        return driver.delete([...prefix, ...path]);
      },
    };
  }
  return view(asyncTree(driver), []);
}

/** Wraps a synchronous view in the async interface. Its underlying operations still block. */
export function asAsyncJsonStore(store: SyncJsonStoreView): AsyncJsonStoreView {
  const viewAt = (path: JsonPath) => asAsyncJsonStore(store.viewAt(path));
  const readSnapshot = async (path?: JsonPath) => store.readSnapshot(path);
  const insert = async (path: JsonPath, value: JsonInput) =>
    store.insertChildWithGeneratedKey(path, value);
  const relative = (path: JsonPath) => path.slice(store.viewPath.length);
  const tree = asyncTree({
    async inspect(path: JsonPath) {
      return store.tree.inspect(relative(path));
    },
    async *keys(path: JsonPath) {
      yield* store.tree.keys(relative(path));
    },
    async set(path, node) {
      store.tree.set(relative(path), node);
    },
    async delete(path) {
      return store.tree.delete(relative(path));
    },
    async push(path, node) {
      return store.tree.push(relative(path), node);
    },
  }).viewAt(store.viewPath);
  return {
    tree,
    viewPath: store.viewPath,
    viewAt,
    at: viewAt,
    get: readSnapshot,
    readSnapshot,
    async inspectNode(path) {
      return store.inspectNode(path);
    },
    childKeys(path) {
      return tree.childKeys(path);
    },
    async set(path, value) {
      store.set(path, value);
    },
    async delete(path) {
      return store.delete(path);
    },
    insertChildWithGeneratedKey: insert,
    push: insert,
  };
}
