import { defineStorageAdapter } from '../../storage-adapter';
import { FileCommitError, FileLockTimeoutError } from '../backend-errors';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout } from 'node:timers/promises';
import { JsonStoreLimitError, resolveJsonStoreLimits } from '../../json/limits';
import {
  asyncSnapshotJson,
  loadSnapshot,
  seedSnapshot,
} from '../whole-tree-as-json-text';
import type {
  SnapshotChange,
  SnapshotFormatOptions,
} from '../whole-tree-as-json-text';
import type { AsyncJsonStoreView } from '../../json/store';
import { toJsonOptions } from '../../json/types';
import type { JsonOptions, JsonStoreOptions } from '../../json/types';
import { DocumentMissingError, StoreFormatError } from '../../tree/errors';

/** @deprecated Use FileJsonStoreOptions with openOrCreateFileJsonStore. */
export interface FileJsonOptions extends JsonOptions, SnapshotFormatOptions {
  lockTimeoutMs?: number | undefined;
}

const SNAPSHOT_READ_FLAGS =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}

async function readSnapshot(
  handle: FileHandle,
  maxBytes: number,
): Promise<string> {
  const stats = await handle.stat();
  if (!stats.isFile())
    throw new StoreFormatError('KVAS snapshot path must be a regular file');
  if (stats.size > maxBytes)
    throw new JsonStoreLimitError('maxBytes', maxBytes);

  const initial = Buffer.allocUnsafe(
    Math.min(stats.size + 1, 16 * 1024 * 1024),
  );
  let bytes = 0;
  while (bytes < initial.length) {
    const { bytesRead } = await handle.read(
      initial,
      bytes,
      initial.length - bytes,
      null,
    );
    if (!bytesRead) return initial.toString('utf8', 0, bytes);
    bytes += bytesRead;
    if (bytes > maxBytes) throw new JsonStoreLimitError('maxBytes', maxBytes);
  }

  // Continue in bounded chunks for unusually large snapshots or a file that
  // grew after stat. The decoder keeps multibyte sequences intact at the seam.
  const chunk = Buffer.allocUnsafe(Math.min(maxBytes - bytes + 1, 64 * 1024));
  const decoder = new StringDecoder('utf8');
  let snapshot = decoder.write(initial);
  for (;;) {
    const length = Math.min(chunk.length, maxBytes - bytes + 1);
    const { bytesRead } = await handle.read(chunk, 0, length, null);
    if (!bytesRead) return snapshot + decoder.end();
    bytes += bytesRead;
    if (bytes > maxBytes) throw new JsonStoreLimitError('maxBytes', maxBytes);
    snapshot += decoder.write(chunk.subarray(0, bytesRead));
  }
}

const localWriters = new Map<string, Set<() => void>>();

async function withLock<T>(
  path: string,
  timeout: number,
  operation: (markWritten: () => void) => Promise<T>,
): Promise<T> {
  const expires = performance.now() + timeout;
  const active = localWriters.get(path);
  const queue = active ?? new Set<() => void>();
  if (active) {
    if (timeout === 0) throw new FileLockTimeoutError(path);
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof globalThis.setTimeout>;
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const scheduleExpiration = () => {
        const remaining = expires - performance.now();
        if (remaining <= 0) {
          queue.delete(start);
          reject(new FileLockTimeoutError(path));
        } else {
          timer = globalThis.setTimeout(
            scheduleExpiration,
            Math.min(remaining, 0x7fff_ffff),
          );
        }
      };
      queue.add(start);
      scheduleExpiration();
    });
  } else {
    localWriters.set(path, queue);
  }

  try {
    if (active && performance.now() >= expires)
      throw new FileLockTimeoutError(path);
    return await withFilesystemLock(path, expires, operation);
  } finally {
    const next = queue.values().next();
    if (next.done) localWriters.delete(path);
    else {
      queue.delete(next.value);
      next.value();
    }
  }
}

async function withFilesystemLock<T>(
  path: string,
  expires: number,
  operation: (markWritten: () => void) => Promise<T>,
): Promise<T> {
  let retryDelay = 8;
  while (true) {
    try {
      await mkdir(path, { mode: 0o700 });
      break;
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
      const remaining = expires - performance.now();
      if (remaining <= 0) throw new FileLockTimeoutError(path);
      await setTimeout(
        Math.min(remaining, retryDelay * (0.5 + Math.random() * 0.5)),
      );
      retryDelay = Math.min(50, retryDelay * 2);
    }
  }
  let finished = false;
  let written = false;
  try {
    const result = await operation(() => {
      written = true;
    });
    finished = true;
    return result;
  } finally {
    try {
      await rmdir(path);
    } catch (error) {
      if (finished) {
        if (written) throw new FileCommitError(error);
        throw error;
      }
      // The original failure governs. Another write will report the leftover lock.
    }
  }
}

async function replaceFile(path: string, snapshot: string): Promise<void> {
  const directory = dirname(path);
  const temporary = join(directory, `.kvas-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  let renamed = false;
  try {
    try {
      await handle.writeFile(snapshot, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    renamed = true;
    if (process.platform !== 'win32') {
      const parent = await open(directory, 'r');
      try {
        await parent.sync();
      } finally {
        await parent.close();
      }
    }
  } catch (error) {
    if (renamed) throw new FileCommitError(error);
    try {
      await unlink(temporary);
    } catch {
      // Preserve the failed write or rename as the primary error.
    }
    throw error;
  }
}

/** @deprecated Use openOrCreateFileJsonStore. This factory replaces blocking scalars by default. */
export async function openFileJson(
  filename: string,
  options?: FileJsonOptions,
): Promise<AsyncJsonStoreView> {
  const timeout = options?.lockTimeoutMs ?? 5000;
  if (!Number.isFinite(timeout) || timeout < 0)
    throw new RangeError('lockTimeoutMs must be a nonnegative finite number');
  const onScalar = options?.onScalar;
  const limits = resolveJsonStoreLimits(options?.limits);
  const requested = resolve(filename);
  const path = join(await realpath(dirname(requested)), basename(requested));
  const lock = path + '.kvas-lock';

  async function readIfPresent() {
    let handle: FileHandle;
    try {
      if (!(await lstat(path)).isFile())
        throw new StoreFormatError('KVAS snapshot path must be a regular file');
      handle = await open(path, SNAPSHOT_READ_FLAGS);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return undefined;
      if (hasCode(error, 'ELOOP')) {
        throw new StoreFormatError('KVAS snapshot path must be a regular file');
      }
      throw error;
    }
    try {
      return await readSnapshot(handle, limits.maxBytes);
    } finally {
      await handle.close();
    }
  }
  async function read() {
    const snapshot = await readIfPresent();
    if (snapshot === undefined)
      throw new DocumentMissingError('KVAS snapshot file no longer exists');
    return snapshot;
  }

  const existing = await readIfPresent();
  if (existing !== undefined) {
    loadSnapshot(existing, onScalar, limits);
  } else {
    await withLock(lock, timeout, async (markWritten) => {
      const current = await readIfPresent();
      if (current === undefined) {
        await replaceFile(
          path,
          seedSnapshot({
            initial: options?.initial,
            limits,
            snapshotFormat: options?.snapshotFormat,
          }),
        );
        markWritten();
      } else loadSnapshot(current, onScalar, limits);
    });
  }

  return asyncSnapshotJson(
    read,
    <T>(edit: (current: string) => SnapshotChange<T>) =>
      withLock(lock, timeout, async (markWritten) => {
        const { result, snapshot } = edit(await read());
        if (snapshot !== undefined) {
          await replaceFile(path, snapshot);
          markWritten();
        }
        return result;
      }),
    onScalar,
    limits,
    undefined,
    options?.snapshotFormat,
  );
}

export interface FileJsonStoreOptions
  extends JsonStoreOptions,
    SnapshotFormatOptions {
  /** Maximum time to wait for another writer, in milliseconds. Defaults to 5000. */
  lockTimeoutMs?: number | undefined;
}

/** Opens or creates a KVAS snapshot file in an existing directory. Ordinary JSON files are not snapshots. */
export async function openOrCreateFileJsonStore(
  filePath: string,
  options?: FileJsonStoreOptions,
): Promise<AsyncJsonStoreView> {
  const settings = Object.assign(toJsonOptions(options), {
    lockTimeoutMs: options?.lockTimeoutMs,
    snapshotFormat: options?.snapshotFormat,
  });
  return openFileJson(filePath, settings);
}

export const fileStorageAdapter = defineStorageAdapter({
  backend: 'file',
  client: 'node-fs',
  format: 'whole-tree-as-json-text',
  open: (options: FileJsonStoreOptions & { filePath: string }) =>
    openOrCreateFileJsonStore(options.filePath, options),
});
