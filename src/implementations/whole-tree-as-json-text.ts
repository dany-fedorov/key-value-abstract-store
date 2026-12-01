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
  jsonPrimitiveBytes,
} from '../json/limits';
import type { JsonStoreLimits, ResolvedJsonStoreLimits } from '../json/limits';
import { memoryJsonDriver } from './memory_js_map-per-branch';
import {
  decodeDocumentTree,
  encodeDocumentTree,
} from './portable-document-tree';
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

export interface SnapshotFormatOptions {
  /** Write compact v2 snapshots. By default, new documents use v1 and edits retain the stored format. */
  snapshotFormat?: 'v1' | 'compact-v2' | undefined;
}

function formatVersion(
  format: SnapshotFormatOptions['snapshotFormat'],
): 1 | 2 | undefined {
  if (format === undefined) return;
  if (format === 'v1') return 1;
  if (format === 'compact-v2') return 2;
  throw new RangeError('snapshotFormat must be v1 or compact-v2');
}

export function seedSnapshot(
  options?: JsonOptions & SnapshotFormatOptions,
): string {
  const limits = resolveJsonStoreLimits(options?.limits);
  return serializeSnapshot(
    seedSnapshotRoot(options?.initial, limits),
    limits,
    formatVersion(options?.snapshotFormat),
  );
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
  if (!Array.isArray(envelope))
    throw new StoreFormatError('Invalid or unsupported JSON store snapshot');
  let root: JsonNode;
  if (
    envelope[0] === 1 &&
    envelope.length === 2 &&
    envelope[1]?.kind === 'branch'
  ) {
    root = envelope[1] as JsonNode;
  } else if (envelope[0] === 2 && envelope.length === 3) {
    root = decodeDocumentTree(envelope[1], envelope[2], limits);
  } else {
    throw new StoreFormatError('Invalid or unsupported JSON store snapshot');
  }
  try {
    return memoryJsonDriver({ onScalar, limits }, root);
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
  root: JsonNode,
  limits: ResolvedJsonStoreLimits,
  version: 1 | 2 = 1,
): string {
  let envelope: unknown[];
  if (version === 2) {
    const { document, metadata } = encodeDocumentTree(root);
    envelope = [2, document, metadata];
  } else {
    envelope = [1, root];
  }
  const snapshot = JSON.stringify(envelope);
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
      bytes += leafOverhead + jsonPrimitiveBytes(node.value);
    } else {
      bytes +=
        node.branchKind.type === 'array'
          ? arrayOverhead + String(node.branchKind.length).length
          : objectOverhead;
      bytes += Math.max(0, node.entries.length - 1); // separators between entries
      for (const [key, child] of node.entries) {
        bytes += 3 + jsonPrimitiveBytes(key); // [key,child]
        visit(child);
      }
    }
    enforceJsonLimit(limits, 'maxBytes', bytes);
  }
  visit(root);
}

interface SnapshotCodec<Snapshot> {
  load(snapshot: Snapshot): SyncJsonDriver;
  save(root: JsonNode, current: Snapshot): Snapshot;
  matches(left: Snapshot, right: Snapshot): boolean;
}

function textCodec(
  onScalar: JsonOptions['onScalar'],
  limits: ResolvedJsonStoreLimits,
  format?: SnapshotFormatOptions['snapshotFormat'],
): SnapshotCodec<string> {
  const version = formatVersion(format);
  return {
    load: (snapshot) => loadSnapshot(snapshot, onScalar, limits),
    save: (root, current) =>
      serializeSnapshot(
        root,
        limits,
        version ?? (/^\s*\[\s*2\s*,/.test(current) ? 2 : 1),
      ),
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
  format?: SnapshotFormatOptions['snapshotFormat'],
): SyncJsonStoreView {
  const limits = resolveJsonStoreLimits(options);
  const codec = textCodec(onScalar, limits, format);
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
  format?: SnapshotFormatOptions['snapshotFormat'],
  checkWriteCapacity?: () => void,
): AsyncJsonStoreView {
  const limits = resolveJsonStoreLimits(options);
  return asyncSnapshotView(
    read,
    update,
    textCodec(onScalar, limits, format),
    limits,
    checkInput,
    checkWriteCapacity,
  );
}

export function asyncSnapshotView<Snapshot>(
  read: () => Promise<Snapshot>,
  update: <T>(edit: SnapshotEdit<T, Snapshot>) => Promise<T>,
  codec: SnapshotCodec<Snapshot>,
  limits: ResolvedJsonStoreLimits,
  checkInput?: (node: JsonNode) => void,
  checkWriteCapacity?: () => void,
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
      ...(checkWriteCapacity ? { checkWriteCapacity } : {}),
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
        checkWriteCapacity?.();
        return mutate(edits.set(path, node));
      },
      async delete(path) {
        return path.length > 0 && mutate(edits.delete(path));
      },
      async push(path, node) {
        checkWriteCapacity?.();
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
    current: Snapshot,
  ): SnapshotChange<T, Snapshot> & { driver: SyncJsonDriver } {
    return {
      result,
      driver,
      snapshot: codec.save(driver.readSubtree([])!, current),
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
        return changed(driver, undefined, current);
      };
    },
    delete(path: Path<JsonKey>): DriverEdit<boolean, Snapshot> {
      checkJsonPath(path, limits);
      return (current) => {
        const driver = codec.load(current);
        return driver.delete(path)
          ? changed(driver, true, current)
          : { result: false };
      };
    },
    push(path: Path<JsonKey>, node: JsonNode): DriverEdit<JsonKey, Snapshot> {
      checkJsonPath(path, limits);
      const input = normalizeJsonNode(node, limits, path.length + 1);
      checkInput?.(input);
      return (current) => {
        const driver = codec.load(current);
        return changed(driver, driver.push(path, input), current);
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
export function createJsonSnapshot(
  options?: JsonStoreOptions & SnapshotFormatOptions,
): string {
  const settings = toJsonOptions(options);
  return seedSnapshot(
    Object.assign(settings, { snapshotFormat: options?.snapshotFormat }),
  );
}

type SnapshotViewOptions = Pick<
  JsonStoreOptions,
  'whenScalarBlocksWrite' | 'limits'
> &
  SnapshotFormatOptions;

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
    options?.snapshotFormat,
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
    undefined,
    options?.snapshotFormat,
  );
}
