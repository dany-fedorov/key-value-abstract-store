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
import type { SyncJsonDriver, SyncJsonStore, AsyncJsonStore } from './store';
import type {
  JsonBranch,
  JsonKey,
  JsonNode,
  JsonOptions,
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

export function memoryJson(options?: JsonOptions): SyncJsonStore {
  return syncJsonView(memoryJsonDriver(options));
}

export function memoryJsonAsync(options?: JsonOptions): AsyncJsonStore {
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
