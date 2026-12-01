import {
  InvalidNodeError,
  RootReplacementError,
  StoreFormatError,
} from '../tree/errors';
import { branch, leaf } from '../tree/types';
import type { Path } from '../tree/types';
import { encodeJson, normalizeJsonNode } from '../json/codec';
import {
  checkJsonPath,
  enforceJsonLimit,
  resolveJsonStoreLimits,
  utf8Length,
} from '../json/limits';
import type { JsonStoreLimits, ResolvedJsonStoreLimits } from '../json/limits';
import { memoryJsonDriver } from './memory_js_map-per-branch';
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
  return serializeSnapshot(seedSnapshotRoot(options?.initial, limits), limits);
}

export function seedSnapshotRoot(
  value: JsonOptions['initial'],
  limits: ResolvedJsonStoreLimits,
): JsonNode {
  const root = encodeJson(value === undefined ? {} : value, limits);
  if (root.kind === 'leaf')
    throw new InvalidNodeError('A JSON root must be an object or an array');
  return root;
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

export interface SnapshotChange<T, Snapshot = string> {
  result: T;
  snapshot?: Snapshot;
}

function checkSnapshotSize(
  snapshot: string,
  limits: ResolvedJsonStoreLimits,
): void {
  enforceJsonLimit(limits, 'maxBytes', snapshot.length);
  enforceJsonLimit(limits, 'maxBytes', utf8Length(snapshot));
}

export function serializeSnapshot(
  root: JsonNode | undefined,
  limits: ResolvedJsonStoreLimits,
): string {
  const snapshot = JSON.stringify([1, root]);
  checkSnapshotSize(snapshot, limits);
  return snapshot;
}

const leafOverhead = JSON.stringify(leaf(null)).length - 4;
const objectOverhead = JSON.stringify(branch({ type: 'object' }, [])).length;
const arrayOverhead =
  JSON.stringify(branch({ type: 'array', length: 0 }, [])).length - 1;

/** Applies the v1 byte budget to a normalized tree without building the v1 string. */
export function checkPortableSnapshotSize(
  root: JsonNode,
  limits: ResolvedJsonStoreLimits,
): void {
  let bytes = 4; // [1,]
  function visit(node: JsonNode) {
    if (node.kind === 'leaf') {
      bytes += leafOverhead + utf8Length(JSON.stringify(node.value));
    } else {
      bytes +=
        node.branchKind.type === 'array'
          ? arrayOverhead + String(node.branchKind.length).length
          : objectOverhead;
      bytes += Math.max(0, node.entries.length - 1); // separators between entries
      for (const [key, child] of node.entries) {
        bytes += 3 + utf8Length(JSON.stringify(key)); // [key,child]
        visit(child);
      }
    }
    enforceJsonLimit(limits, 'maxBytes', bytes);
  }
  visit(root);
}

interface SnapshotCodec<Snapshot> {
  load(snapshot: Snapshot): SyncJsonDriver;
  save(root: JsonNode): Snapshot;
  matches(left: Snapshot, right: Snapshot): boolean;
}

function textCodec(
  onScalar: JsonOptions['onScalar'],
  limits: ResolvedJsonStoreLimits,
): SnapshotCodec<string> {
  return {
    load: (snapshot) => loadSnapshot(snapshot, onScalar, limits),
    save: (root) => serializeSnapshot(root, limits),
    matches: (left, right) => left === right,
  };
}

type SnapshotState<Snapshot> = { snapshot: Snapshot; driver: SyncJsonDriver };
type DriverEdit<T, Snapshot> = (
  current: Snapshot,
) => SnapshotChange<T, Snapshot> & { driver?: SyncJsonDriver };

function snapshotCache<Snapshot>(codec: SnapshotCodec<Snapshot>) {
  let cached: SnapshotState<Snapshot> | undefined;
  return {
    read(snapshot: Snapshot): SyncJsonDriver {
      if (cached && codec.matches(cached.snapshot, snapshot))
        return cached.driver;
      const driver = codec.load(snapshot);
      cached = { snapshot, driver };
      return driver;
    },
    stage<T>(edit: DriverEdit<T, Snapshot>) {
      let candidate: SnapshotState<Snapshot> | undefined;
      return {
        apply(current: Snapshot): SnapshotChange<T, Snapshot> {
          candidate = undefined;
          const { driver, ...change } = edit(current);
          if (driver && change.snapshot !== undefined)
            candidate = { snapshot: change.snapshot, driver };
          return change;
        },
        commit() {
          if (candidate) cached = candidate;
        },
      };
    },
  };
}

export function syncSnapshotJson(
  read: () => string,
  update: <T>(edit: SnapshotEdit<T>) => T,
  onScalar?: JsonOptions['onScalar'],
  options?: JsonStoreLimits,
): SyncJsonStoreView {
  const limits = resolveJsonStoreLimits(options);
  const codec = textCodec(onScalar, limits);
  const cache = snapshotCache(codec);
  const view = () => cache.read(read());
  const edits = snapshotEdits(codec, limits);
  function mutate<T>(edit: DriverEdit<T, string>): T {
    const staged = cache.stage(edit);
    const result = update(staged.apply);
    staged.commit();
    return result;
  }
  return syncJsonView(
    {
      inspect: (path) => view().inspect(path),
      keys: (path) => view().keys(path),
      readSubtree: (path) => view().readSubtree(path),
      set: (path, node) => mutate(edits.set(path, node)),
      delete: (path) => path.length > 0 && mutate(edits.delete(path)),
      push: (path, node) => mutate(edits.push(path, node)),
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
  return asyncSnapshotView(
    read,
    update,
    textCodec(onScalar, limits),
    limits,
    checkInput,
  );
}

export function asyncSnapshotView<Snapshot>(
  read: () => Promise<Snapshot>,
  update: <T>(edit: SnapshotEdit<T, Snapshot>) => Promise<T>,
  codec: SnapshotCodec<Snapshot>,
  limits: ResolvedJsonStoreLimits,
  checkInput?: (node: JsonNode) => void,
): AsyncJsonStoreView {
  const cache = snapshotCache(codec);
  const view = async () => cache.read(await read());
  const edits = snapshotEdits(codec, limits, checkInput);
  async function mutate<T>(edit: DriverEdit<T, Snapshot>): Promise<T> {
    const staged = cache.stage(edit);
    const result = await update(staged.apply);
    staged.commit();
    return result;
  }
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
        return mutate(edits.set(path, node));
      },
      async delete(path) {
        return path.length > 0 && mutate(edits.delete(path));
      },
      async push(path, node) {
        return mutate(edits.push(path, node));
      },
    },
    limits,
  );
}

function snapshotEdits<Snapshot>(
  codec: SnapshotCodec<Snapshot>,
  limits: ResolvedJsonStoreLimits,
  checkInput?: (node: JsonNode) => void,
) {
  function changed<T>(
    driver: SyncJsonDriver,
    result: T,
  ): SnapshotChange<T, Snapshot> & { driver: SyncJsonDriver } {
    return {
      result,
      driver,
      snapshot: codec.save(driver.readSubtree([])!),
    };
  }
  return {
    set(path: Path<JsonKey>, node: JsonNode): DriverEdit<void, Snapshot> {
      if (!path.length) throw new RootReplacementError();
      checkJsonPath(path, limits);
      const input = normalizeJsonNode(node, limits, path.length);
      checkInput?.(input);
      return (current) => {
        const driver = codec.load(current);
        driver.set(path, input);
        return changed(driver, undefined);
      };
    },
    delete(path: Path<JsonKey>): DriverEdit<boolean, Snapshot> {
      checkJsonPath(path, limits);
      return (current) => {
        const driver = codec.load(current);
        return driver.delete(path) ? changed(driver, true) : { result: false };
      };
    },
    push(path: Path<JsonKey>, node: JsonNode): DriverEdit<JsonKey, Snapshot> {
      checkJsonPath(path, limits);
      const input = normalizeJsonNode(node, limits, path.length + 1);
      checkInput?.(input);
      return (current) => {
        const driver = codec.load(current);
        return changed(driver, driver.push(path, input));
      };
    },
  };
}

/** Apply the edit to the latest committed text. Publish its optional replacement
 * and return its result atomically. A failed edit must leave the old text intact.
 * Optimistic backends may re-run an edit on a newer snapshot before committing. */
export type SnapshotEdit<T, Snapshot = string> = (
  current: Snapshot,
) => SnapshotChange<T, Snapshot>;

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
