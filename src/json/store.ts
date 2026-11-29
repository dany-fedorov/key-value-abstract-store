import { asyncTree, syncTree } from '../tree/scope';
import { RootReplacementError } from '../tree/errors';
import type {
  AsyncAllocatingDriver,
  AsyncAllocatingTree,
  AsyncTreeWithGeneratedKeys,
  SyncAllocatingDriver,
  SyncAllocatingTree,
  SyncTreeWithGeneratedKeys,
} from '../tree/types';
import { decodeJson, encodeJson } from './codec';
import type {
  JsonBranch,
  JsonKey,
  JsonInput,
  JsonPath,
  JsonNode,
  JsonPrimitive,
  JsonValue,
} from './types';

/** Synchronous JSON operations. Individual writes are atomic. A sequence of calls can race. */
export interface SyncJsonStore {
  readonly tree: SyncAllocatingTree<JsonKey, JsonPrimitive, JsonBranch>;
  at(path: JsonPath): SyncJsonStore;
  get(path: JsonPath): JsonValue | undefined;
  /** Copies and stores value, creating missing parents. Throws at the absolute root. */
  set(path: JsonPath, value: JsonInput): void;
  /** Removes a subtree. An array index leaves a hole. The absolute root returns false. */
  delete(path: JsonPath): boolean;
  push(path: JsonPath, value: JsonInput): JsonKey;
}

/** A synchronous JSON document view with named reads and key generation. */
export interface SyncJsonStoreView extends SyncJsonStore {
  readonly tree: SyncTreeWithGeneratedKeys<JsonKey, JsonPrimitive, JsonBranch>;
  /** Absolute path of this live view, with an empty path at the document root. */
  readonly viewPath: JsonPath;
  /** Creates a live nested view without checking existence or performing I/O. */
  viewAt(path: JsonPath): SyncJsonStoreView;
  at(path: JsonPath): SyncJsonStoreView;
  /** Reads a detached subtree. Absence yields undefined and stored null stays null. */
  readSnapshot(path?: JsonPath): JsonValue | undefined;
  /** Inspects a node without materializing its descendants in the result. Backend costs vary. */
  inspectNode(path?: JsonPath): ReturnType<SyncJsonStore['tree']['inspect']>;
  /** Iterates immediate present keys in unspecified order. Close or exhaust remote iterators. */
  childKeys(path?: JsonPath): ReturnType<SyncJsonStore['tree']['keys']>;
  /** Inserts one child and returns its key. Missing JSON containers become arrays. */
  insertChildWithGeneratedKey(parentPath: JsonPath, value: JsonInput): JsonKey;
}

export interface SyncJsonDriver
  extends SyncAllocatingDriver<JsonKey, JsonPrimitive, JsonBranch> {
  readSubtree(path: JsonPath): JsonNode | undefined;
}

export function syncJsonView(driver: SyncJsonDriver): SyncJsonStoreView {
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
      return driver.push(absolute, encodeJson(value));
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
        return driver.set(absolute, encodeJson(value));
      },
      delete(path) {
        return driver.delete([...prefix, ...path]);
      },
    };
  }
  return view(syncTree(driver), []);
}

/** Promise-based JSON operations. Individual writes are atomic. A sequence of calls can race. */
export interface AsyncJsonStore {
  readonly tree: AsyncAllocatingTree<JsonKey, JsonPrimitive, JsonBranch>;
  at(path: JsonPath): AsyncJsonStore;
  get(path: JsonPath): Promise<JsonValue | undefined>;
  /** Copies and stores value, creating missing parents. Rejects at the absolute root. */
  set(path: JsonPath, value: JsonInput): Promise<void>;
  /** Removes a subtree. An array index leaves a hole. The absolute root returns false. */
  delete(path: JsonPath): Promise<boolean>;
  push(path: JsonPath, value: JsonInput): Promise<JsonKey>;
}

/** A promise-based JSON document view with named reads and key generation. */
export interface AsyncJsonStoreView extends AsyncJsonStore {
  readonly tree: AsyncTreeWithGeneratedKeys<JsonKey, JsonPrimitive, JsonBranch>;
  /** Absolute path of this live view, with an empty path at the document root. */
  readonly viewPath: JsonPath;
  /** Creates a live nested view without checking existence or performing I/O. */
  viewAt(path: JsonPath): AsyncJsonStoreView;
  at(path: JsonPath): AsyncJsonStoreView;
  /** Reads a detached subtree. Absence yields undefined and stored null stays null. */
  readSnapshot(path?: JsonPath): Promise<JsonValue | undefined>;
  /** Inspects a node without materializing its descendants in the result. Backend costs vary. */
  inspectNode(path?: JsonPath): ReturnType<AsyncJsonStore['tree']['inspect']>;
  /** Iterates immediate present keys in unspecified order. Close or exhaust remote iterators. */
  childKeys(path?: JsonPath): ReturnType<AsyncJsonStore['tree']['keys']>;
  /** Inserts one child and returns its key. Missing JSON containers become arrays. */
  insertChildWithGeneratedKey(
    parentPath: JsonPath,
    value: JsonInput,
  ): Promise<JsonKey>;
}

export interface AsyncJsonDriver
  extends AsyncAllocatingDriver<JsonKey, JsonPrimitive, JsonBranch> {
  readSubtree(path: JsonPath): Promise<JsonNode | undefined>;
}

export function asyncJsonView(driver: AsyncJsonDriver): AsyncJsonStoreView {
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
      return driver.push(absolute, encodeJson(value));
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
        return driver.set(absolute, encodeJson(value));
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
    async *childKeys(path) {
      yield* store.childKeys(path);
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
