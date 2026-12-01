import { defineStorageAdapter } from '../../storage-adapter';
import { createMemoryDriver } from './tree';
import { InvalidNodeError } from '../../tree/errors';
import { encodeJson, normalizeJsonNode } from '../../json/codec';
import {
  checkJsonPath,
  checkJsonSubtreePaths,
  enforceJsonLimit,
  jsonBudget,
  resolveJsonStoreLimits,
  utf8Length,
} from '../../json/limits';
import {
  jsonKindAfterInsert,
  jsonParentKind,
  largerCanonicalDecimalKey,
  nextJsonKey,
  rejectBlockingScalar,
  validateJsonKey,
  validateJsonPath,
} from '../../json/policy';
import { asyncJsonView, syncJsonView } from '../../json/store';
import type {
  SyncJsonDriver,
  SyncJsonStoreView,
  AsyncJsonStoreView,
} from '../../json/store';
import { toJsonOptions } from '../../json/types';
import type {
  JsonBranch,
  JsonKey,
  JsonNode,
  JsonOptions,
  JsonStoreOptions,
  JsonPrimitive,
} from '../../json/types';

export function memoryJsonDriver(
  options?: JsonOptions,
  snapshot?: JsonNode,
): SyncJsonDriver {
  const limits = resolveJsonStoreLimits(options?.limits);
  const seed = snapshot === undefined ? options?.initial : undefined;
  const initial = seed === undefined ? snapshot : encodeJson(seed, limits);
  if (initial?.kind === 'leaf')
    throw new InvalidNodeError('A JSON root must be an object or an array');
  const driver = createMemoryDriver<JsonKey, JsonPrimitive, JsonBranch>(
    {
      rootKind: { type: 'object' },
      parentKind: jsonParentKind,
      parentKindUsesPath: false,
      validatePath: validateJsonPath,
      measureKey: (key) => utf8Length(JSON.stringify(key)),
      validateKey: validateJsonKey,
      onInsert(kind, key) {
        const updated = jsonKindAfterInsert(kind, key);
        if (updated.type === 'array')
          enforceJsonLimit(limits, 'maxArrayLength', updated.length);
        return updated;
      },
      ...(options?.onScalar === 'error'
        ? { onBlocked: rejectBlockingScalar }
        : {}),
      selectAllocationKey: largerCanonicalDecimalKey,
      allocate(kind, maximum, path) {
        const key = nextJsonKey(
          kind,
          typeof maximum === 'string' ? maximum : null,
          path,
        );
        checkJsonPath([...path, key], limits);
        return key;
      },
      normalizeInput(node, path) {
        const input = normalizeJsonNode(node, limits, path?.length);
        if (path !== undefined) checkJsonSubtreePaths(input, path, limits);
        return input;
      },
    },
    initial,
  );
  return {
    inspect(path) {
      checkJsonPath(path, limits);
      const node = driver.inspect(path);
      return node.kind === 'branch'
        ? { ...node, branchKind: { ...node.branchKind } }
        : node;
    },
    keys(path) {
      checkJsonPath(path, limits);
      return driver.keys(path, (count, bytes, keys) => {
        if (count <= limits.maxNodes && bytes <= limits.maxBytes) return;
        // Keep the first reported limit consistent with per-key validation.
        const budget = jsonBudget(limits);
        for (const key of keys()) budget.visit(0, key);
      });
    },
    readSubtree(path) {
      checkJsonPath(path, limits);
      const budget = jsonBudget(limits, path.length);
      return driver.readSubtree(path, (node, depth, key) => {
        budget.visit(depth, key);
        if (node.kind === 'leaf') budget.scalar(node.value);
        else if (node.branchKind.type === 'array')
          budget.array(node.branchKind.length);
      });
    },
    set(path, input) {
      checkJsonPath(path, limits);
      driver.set(path, input);
    },
    delete(path) {
      checkJsonPath(path, limits);
      return driver.delete(path);
    },
    push(path, input) {
      checkJsonPath(path, limits);
      return driver.push(path, input);
    },
  };
}

/** @deprecated Use createMemoryJsonStore. This factory replaces blocking scalars by default. */
export function memoryJson(options?: JsonOptions): SyncJsonStoreView {
  return syncJsonView(memoryJsonDriver(options), options?.limits);
}

/** @deprecated Use createAsyncMemoryJsonStore. This factory replaces blocking scalars by default. */
export function memoryJsonAsync(options?: JsonOptions): AsyncJsonStoreView {
  const driver = memoryJsonDriver(options);
  return asyncJsonView(
    {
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
    },
    options?.limits,
  );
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

export const memoryStorageAdapter = defineStorageAdapter({
  backend: 'memory',
  client: 'js',
  format: 'map-per-branch',
  open: createMemoryJsonStore,
});
