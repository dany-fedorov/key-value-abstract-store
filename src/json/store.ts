import { asyncTree, syncTree } from '../tree/scope';
import { RootMutationError } from '../tree/errors';
import type {
  AsyncAllocatingDriver,
  AsyncAllocatingTree,
  Path,
  SyncAllocatingDriver,
  SyncAllocatingTree,
} from '../tree/types';
import { decodeJson, encodeJson } from './codec';
import type {
  JsonBranch,
  JsonKey,
  JsonNode,
  JsonPrimitive,
  JsonValue,
} from './types';

type JsonPath = Path<JsonKey>;

export interface SyncJsonStore {
  readonly tree: SyncAllocatingTree<JsonKey, JsonPrimitive, JsonBranch>;
  at(path: JsonPath): SyncJsonStore;
  get(path: JsonPath): JsonValue | undefined;
  set(path: JsonPath, value: JsonValue): void;
  delete(path: JsonPath): boolean;
  push(path: JsonPath, value: JsonValue): JsonKey;
}

export interface SyncJsonDriver
  extends SyncAllocatingDriver<JsonKey, JsonPrimitive, JsonBranch> {
  readSubtree(path: JsonPath): JsonNode | undefined;
}

export function syncJsonView(driver: SyncJsonDriver): SyncJsonStore {
  function view(tree: SyncJsonStore['tree'], prefix: JsonPath): SyncJsonStore {
    return {
      tree,
      at: (path) => {
        const relative = [...path];
        return view(tree.at(relative), [...prefix, ...relative]);
      },
      get(path) {
        const node = driver.readSubtree([...prefix, ...path]);
        return node === undefined ? undefined : decodeJson(node);
      },
      set(path, value) {
        const absolute = [...prefix, ...path];
        if (!absolute.length) throw new RootMutationError();
        return driver.set(absolute, encodeJson(value));
      },
      delete(path) {
        return driver.delete([...prefix, ...path]);
      },
      push(path, value) {
        const absolute = [...prefix, ...path];
        return driver.push(absolute, encodeJson(value));
      },
    };
  }
  return view(syncTree(driver), []);
}

export interface AsyncJsonStore {
  readonly tree: AsyncAllocatingTree<JsonKey, JsonPrimitive, JsonBranch>;
  at(path: JsonPath): AsyncJsonStore;
  get(path: JsonPath): Promise<JsonValue | undefined>;
  set(path: JsonPath, value: JsonValue): Promise<void>;
  delete(path: JsonPath): Promise<boolean>;
  push(path: JsonPath, value: JsonValue): Promise<JsonKey>;
}

export interface AsyncJsonDriver
  extends AsyncAllocatingDriver<JsonKey, JsonPrimitive, JsonBranch> {
  readSubtree(path: JsonPath): Promise<JsonNode | undefined>;
}

export function asyncJsonView(driver: AsyncJsonDriver): AsyncJsonStore {
  function view(
    tree: AsyncJsonStore['tree'],
    prefix: JsonPath,
  ): AsyncJsonStore {
    return {
      tree,
      at: (path) => {
        const relative = [...path];
        return view(tree.at(relative), [...prefix, ...relative]);
      },
      async get(path) {
        const node = await driver.readSubtree([...prefix, ...path]);
        return node === undefined ? undefined : decodeJson(node);
      },
      async set(path, value) {
        const absolute = [...prefix, ...path];
        if (!absolute.length) throw new RootMutationError();
        return driver.set(absolute, encodeJson(value));
      },
      async delete(path) {
        return driver.delete([...prefix, ...path]);
      },
      async push(path, value) {
        const absolute = [...prefix, ...path];
        return driver.push(absolute, encodeJson(value));
      },
    };
  }
  return view(asyncTree(driver), []);
}
