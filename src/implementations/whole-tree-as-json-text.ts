import {
  InvalidNodeError,
  RootReplacementError,
  StoreFormatError,
} from '../tree/errors';
import type { Path } from '../tree/types';
import { encodeJson, normalizeJsonNode } from '../json/codec';
import {
  checkJsonPath,
  enforceJsonLimit,
  resolveJsonStoreLimits,
  utf8Length,
} from '../json/limits';
import type { JsonStoreLimits, ResolvedJsonStoreLimits } from '../json/limits';
import { memoryJsonDriver } from './memory_js_map-per-branch/json';
import { asyncJsonView, syncJsonView } from '../json/store';
import type {
  AsyncJsonStoreView,
  SyncJsonDriver,
  SyncJsonStoreView,
} from '../json/store';
import { toJsonOptions } from '../json/types';
import type {
  JsonKey,
  JsonNode,
  JsonOptions,
  JsonStoreOptions,
} from '../json/types';

export function seedSnapshot(options?: JsonOptions): string {
  const limits = resolveJsonStoreLimits(options?.limits);
  const value = options?.initial;
  const root = encodeJson(value === undefined ? {} : value, limits);
  if (root.kind === 'leaf')
    throw new InvalidNodeError('A JSON root must be an object or an array');
  return serializeSnapshot(root, limits);
}

export function loadSnapshot(
  snapshot: string,
  onScalar: JsonOptions['onScalar'],
  options?: JsonStoreLimits,
): SyncJsonDriver {
  const limits = resolveJsonStoreLimits(options);
  checkSnapshotSize(snapshot, limits);
  let envelope: unknown;
  try {
    envelope = JSON.parse(snapshot);
  } catch (error) {
    throw new StoreFormatError('Invalid JSON store snapshot', error);
  }
  if (
    !Array.isArray(envelope) ||
    envelope.length !== 2 ||
    envelope[0] !== 1 ||
    envelope[1]?.kind !== 'branch'
  ) {
    throw new StoreFormatError('Invalid or unsupported JSON store snapshot');
  }
  try {
    return memoryJsonDriver({ onScalar, limits }, envelope[1] as JsonNode);
  } catch (error) {
    if (!(error instanceof InvalidNodeError)) throw error;
    throw new StoreFormatError('Invalid JSON store snapshot contents', error);
  }
}

export interface SnapshotChange<T> {
  result: T;
  snapshot?: string;
}

function checkSnapshotSize(
  snapshot: string,
  limits: ResolvedJsonStoreLimits,
): void {
  enforceJsonLimit(limits, 'maxBytes', snapshot.length);
  enforceJsonLimit(limits, 'maxBytes', utf8Length(snapshot));
}

function serializeSnapshot(
  root: JsonNode | undefined,
  limits: ResolvedJsonStoreLimits,
): string {
  const snapshot = JSON.stringify([1, root]);
  checkSnapshotSize(snapshot, limits);
  return snapshot;
}

function snapshotReader(
  onScalar: JsonOptions['onScalar'],
  limits: ResolvedJsonStoreLimits,
) {
  let cached: { snapshot: string; driver: SyncJsonDriver } | undefined;
  return (snapshot: string): SyncJsonDriver => {
    if (cached?.snapshot === snapshot) return cached.driver;
    const driver = loadSnapshot(snapshot, onScalar, limits);
    cached = { snapshot, driver };
    return driver;
  };
}

export function syncSnapshotJson(
  read: () => string,
  update: <T>(edit: SnapshotEdit<T>) => T,
  onScalar?: JsonOptions['onScalar'],
  options?: JsonStoreLimits,
): SyncJsonStoreView {
  const limits = resolveJsonStoreLimits(options);
  const parse = snapshotReader(onScalar, limits);
  const view = () => parse(read());
  const edits = snapshotEdits(onScalar, limits);
  return syncJsonView(
    {
      inspect: (path) => view().inspect(path),
      keys: (path) => view().keys(path),
      readSubtree: (path) => view().readSubtree(path),
      set: (path, node) => update(edits.set(path, node)),
      delete: (path) => path.length > 0 && update(edits.delete(path)),
      push: (path, node) => update(edits.push(path, node)),
    },
    limits,
  );
}

export function asyncSnapshotJson(
  read: () => Promise<string>,
  update: <T>(edit: SnapshotEdit<T>) => Promise<T>,
  onScalar?: JsonOptions['onScalar'],
  options?: JsonStoreLimits,
  checkInput?: (node: JsonNode) => void,
): AsyncJsonStoreView {
  const limits = resolveJsonStoreLimits(options);
  const parse = snapshotReader(onScalar, limits);
  const view = async () => parse(await read());
  const edits = snapshotEdits(onScalar, limits, checkInput);
  return asyncJsonView(
    {
      async inspect(path) {
        return (await view()).inspect(path);
      },
      async *keys(path) {
        yield* (await view()).keys(path);
      },
      async readSubtree(path) {
        return (await view()).readSubtree(path);
      },
      async set(path, node) {
        return update(edits.set(path, node));
      },
      async delete(path) {
        return path.length > 0 && update(edits.delete(path));
      },
      async push(path, node) {
        return update(edits.push(path, node));
      },
    },
    limits,
  );
}

function snapshotEdits(
  onScalar: JsonOptions['onScalar'],
  limits: ResolvedJsonStoreLimits,
  checkInput?: (node: JsonNode) => void,
) {
  function changed<T>(driver: SyncJsonDriver, result: T): SnapshotChange<T> {
    return {
      result,
      snapshot: serializeSnapshot(driver.readSubtree([]), limits),
    };
  }
  return {
    set(path: Path<JsonKey>, node: JsonNode): SnapshotEdit<void> {
      if (!path.length) throw new RootReplacementError();
      checkJsonPath(path, limits);
      const input = normalizeJsonNode(node, limits, path.length);
      checkInput?.(input);
      return (current) => {
        const driver = loadSnapshot(current, onScalar, limits);
        driver.set(path, input);
        return changed(driver, undefined);
      };
    },
    delete(path: Path<JsonKey>): SnapshotEdit<boolean> {
      checkJsonPath(path, limits);
      return (current) => {
        const driver = loadSnapshot(current, onScalar, limits);
        return driver.delete(path) ? changed(driver, true) : { result: false };
      };
    },
    push(path: Path<JsonKey>, node: JsonNode): SnapshotEdit<JsonKey> {
      checkJsonPath(path, limits);
      const input = normalizeJsonNode(node, limits, path.length + 1);
      checkInput?.(input);
      return (current) => {
        const driver = loadSnapshot(current, onScalar, limits);
        return changed(driver, driver.push(path, input));
      };
    },
  };
}

/** Apply the edit to the latest committed text. Publish its optional replacement
 * and return its result atomically. A failed edit must leave the old text intact.
 * Optimistic backends may re-run an edit on a newer snapshot before committing. */
export type SnapshotEdit<T> = (current: string) => SnapshotChange<T>;

export interface SyncJsonSnapshotStorage {
  read(): string;
  update<T>(edit: SnapshotEdit<T>): T;
}

export interface AsyncJsonSnapshotStorage {
  read(): Promise<string>;
  update<T>(edit: SnapshotEdit<T>): Promise<T>;
}

/** Initial contents for an absent document. Persist these only on creation. */
export function createJsonSnapshot(options?: JsonStoreOptions): string {
  return seedSnapshot(toJsonOptions(options));
}

type SnapshotViewOptions = Pick<
  JsonStoreOptions,
  'whenScalarBlocksWrite' | 'limits'
>;

/** Wraps an initialized snapshot store with the shared JSON and tree operations. */
export function createSyncJsonStoreFromSnapshotStorage(
  storage: SyncJsonSnapshotStorage,
  options?: SnapshotViewOptions,
): SyncJsonStoreView {
  const settings = toJsonOptions(options);
  return syncSnapshotJson(
    () => storage.read(),
    (edit) => storage.update(edit),
    settings.onScalar,
    settings.limits,
  );
}

export function createAsyncJsonStoreFromSnapshotStorage(
  storage: AsyncJsonSnapshotStorage,
  options?: SnapshotViewOptions,
): AsyncJsonStoreView {
  const settings = toJsonOptions(options);
  return asyncSnapshotJson(
    () => storage.read(),
    (edit) => storage.update(edit),
    settings.onScalar,
    settings.limits,
  );
}
