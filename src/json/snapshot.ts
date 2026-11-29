import {
  InvalidNodeError,
  RootReplacementError,
  StoreFormatError,
} from '../tree/errors';
import type { Path } from '../tree/types';
import { encodeJson, normalizeJsonNode } from './codec';
import { memoryJsonDriver } from './memory';
import { asyncJsonView, syncJsonView } from './store';
import type {
  AsyncJsonStoreView,
  SyncJsonDriver,
  SyncJsonStoreView,
} from './store';
import type { JsonKey, JsonNode, JsonOptions } from './types';

export function seedSnapshot(options?: JsonOptions): string {
  const value = options?.initial;
  const root = normalizeJsonNode(encodeJson(value === undefined ? {} : value));
  if (root.kind === 'leaf')
    throw new InvalidNodeError('A JSON root must be an object or an array');
  return JSON.stringify([1, root]);
}

export function loadSnapshot(
  snapshot: string,
  onScalar: JsonOptions['onScalar'],
): SyncJsonDriver {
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
    return memoryJsonDriver(
      onScalar === undefined ? {} : { onScalar },
      envelope[1] as JsonNode,
    );
  } catch (error) {
    if (!(error instanceof InvalidNodeError)) throw error;
    throw new StoreFormatError('Invalid JSON store snapshot contents', error);
  }
}

export interface SnapshotChange<T> {
  result: T;
  snapshot?: string;
}

type Edit<T> = (current: string) => SnapshotChange<T>;

function changed<T>(driver: SyncJsonDriver, result: T): SnapshotChange<T> {
  return { result, snapshot: JSON.stringify([1, driver.readSubtree([])]) };
}

export function syncSnapshotJson(
  read: () => string,
  update: <T>(edit: Edit<T>) => T,
  onScalar?: JsonOptions['onScalar'],
): SyncJsonStoreView {
  const view = () => loadSnapshot(read(), onScalar);
  const edits = snapshotEdits(onScalar);
  return syncJsonView({
    inspect: (path) => view().inspect(path),
    keys: (path) => view().keys(path),
    readSubtree: (path) => view().readSubtree(path),
    set: (path, node) => update(edits.set(path, node)),
    delete: (path) => path.length > 0 && update(edits.delete(path)),
    push: (path, node) => update(edits.push(path, node)),
  });
}

export function asyncSnapshotJson(
  read: () => Promise<string>,
  update: <T>(edit: Edit<T>) => Promise<T>,
  onScalar?: JsonOptions['onScalar'],
): AsyncJsonStoreView {
  const view = async () => loadSnapshot(await read(), onScalar);
  const edits = snapshotEdits(onScalar);
  return asyncJsonView({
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
  });
}

function snapshotEdits(onScalar: JsonOptions['onScalar']) {
  return {
    set(path: Path<JsonKey>, node: JsonNode): Edit<void> {
      if (!path.length) throw new RootReplacementError();
      const input = normalizeJsonNode(node);
      return (current) => {
        const driver = loadSnapshot(current, onScalar);
        driver.set(path, input);
        return changed(driver, undefined);
      };
    },
    delete(path: Path<JsonKey>): Edit<boolean> {
      return (current) => {
        const driver = loadSnapshot(current, onScalar);
        return driver.delete(path) ? changed(driver, true) : { result: false };
      };
    },
    push(path: Path<JsonKey>, node: JsonNode): Edit<JsonKey> {
      const input = normalizeJsonNode(node);
      return (current) => {
        const driver = loadSnapshot(current, onScalar);
        return changed(driver, driver.push(path, input));
      };
    },
  };
}
