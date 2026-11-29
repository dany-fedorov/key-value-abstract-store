import { createMemoryDriver } from '../tree/memory';
import { InvalidNodeError } from '../tree/errors';
import { encodeJson, normalizeJsonNode } from './codec';
import {
  allocateJsonKey,
  jsonKindAfterInsert,
  jsonParentKind,
  rejectBlockingScalar,
  validateJsonKey,
  validateJsonPath,
} from './policy';
import { asyncJsonView, syncJsonView } from './store';
import type {
  SyncJsonDriver,
  SyncJsonStoreView,
  AsyncJsonStoreView,
} from './store';
import { toJsonOptions } from './types';
import type {
  JsonBranch,
  JsonKey,
  JsonNode,
  JsonOptions,
  JsonStoreOptions,
  JsonPrimitive,
} from './types';

export function memoryJsonDriver(
  options?: JsonOptions,
  snapshot?: JsonNode,
): SyncJsonDriver {
  const initial =
    snapshot ??
    (options?.initial === undefined ? undefined : encodeJson(options.initial));
  if (initial?.kind === 'leaf')
    throw new InvalidNodeError('A JSON root must be an object or an array');
  const driver = createMemoryDriver<JsonKey, JsonPrimitive, JsonBranch>(
    {
      rootKind: { type: 'object' },
      parentKind: jsonParentKind,
      validatePath: validateJsonPath,
      validateKey: validateJsonKey,
      onInsert: jsonKindAfterInsert,
      ...(options?.onScalar === 'error'
        ? { onBlocked: rejectBlockingScalar }
        : {}),
      allocate: allocateJsonKey,
      normalizeInput: normalizeJsonNode,
    },
    initial,
  );
  return {
    ...driver,
    inspect(path) {
      const node = driver.inspect(path);
      return node.kind === 'branch'
        ? { ...node, branchKind: { ...node.branchKind } }
        : node;
    },
  };
}

/** Creates a synchronous memory-backed JSON store with the original scalar policy. */
export function memoryJson(options?: JsonOptions): SyncJsonStoreView {
  return syncJsonView(memoryJsonDriver(options));
}

/** Creates an in-memory store immediately. Its operations return promises or async iterables. */
export function memoryJsonAsync(options?: JsonOptions): AsyncJsonStoreView {
  const driver = memoryJsonDriver(options);
  return asyncJsonView({
    async inspect(path) {
      return driver.inspect(path);
    },
    async *keys(path) {
      yield* driver.keys(path);
    },
    async readSubtree(path) {
      return driver.readSubtree(path);
    },
    async set(path, node) {
      driver.set(path, node);
    },
    async delete(path) {
      return driver.delete(path);
    },
    async push(path, node) {
      return driver.push(path, node);
    },
  });
}

/** Creates a synchronous memory store that rejects writes blocked by a scalar by default. */
export function createMemoryJsonStore(
  options?: JsonStoreOptions,
): SyncJsonStoreView {
  return memoryJson(toJsonOptions(options));
}

/** Creates a memory store with asynchronous operations. The factory itself returns immediately. */
export function createAsyncMemoryJsonStore(
  options?: JsonStoreOptions,
): AsyncJsonStoreView {
  return memoryJsonAsync(toJsonOptions(options));
}
