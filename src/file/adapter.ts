import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import {
  asyncSnapshotJson,
  loadSnapshot,
  seedSnapshot,
} from '../json/snapshot';
import type { SnapshotChange } from '../json/snapshot';
import type { AsyncJsonStore } from '../json/store';
import type { JsonOptions } from '../json/types';

export interface FileJsonOptions extends JsonOptions {
  lockTimeoutMs?: number;
}

export class FileCommitError extends Error {
  constructor(readonly cause: unknown) {
    super(
      'The KVAS file update may have committed. Read the store before retrying.',
    );
    this.name = 'FileCommitError';
  }
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}

async function withLock<T>(
  path: string,
  timeout: number,
  operation: () => Promise<T>,
): Promise<T> {
  const expires = performance.now() + timeout;
  while (true) {
    try {
      await mkdir(path, { mode: 0o700 });
      break;
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
      const remaining = expires - performance.now();
      if (remaining <= 0)
        throw new Error(`Timed out acquiring KVAS file lock at ${path}`);
      await setTimeout(Math.min(remaining, 10));
    }
  }
  let finished = false;
  try {
    const result = await operation();
    finished = true;
    return result;
  } finally {
    try {
      await rmdir(path);
    } catch (error) {
      if (finished) throw new FileCommitError(error);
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
    throw error;
  } finally {
    if (!renamed) await unlink(temporary);
  }
}

export async function openFileJson(
  filename: string,
  options?: FileJsonOptions,
): Promise<AsyncJsonStore> {
  const timeout = options?.lockTimeoutMs ?? 5000;
  if (!Number.isFinite(timeout) || timeout < 0)
    throw new RangeError('lockTimeoutMs must be a nonnegative finite number');
  const onScalar = options?.onScalar;
  const requested = resolve(filename);
  const path = join(await realpath(dirname(requested)), basename(requested));
  const lock = path + '.kvas-lock';

  async function readIfPresent() {
    try {
      if (!(await lstat(path)).isFile())
        throw new Error('KVAS snapshot path must be a regular file');
      return await readFile(path, 'utf8');
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return undefined;
      throw error;
    }
  }
  async function read() {
    const snapshot = await readIfPresent();
    if (snapshot === undefined)
      throw new Error('KVAS snapshot file no longer exists');
    return snapshot;
  }

  const existing = await readIfPresent();
  if (existing !== undefined) {
    loadSnapshot(existing, onScalar);
  } else {
    await withLock(lock, timeout, async () => {
      const current = await readIfPresent();
      if (current === undefined) await replaceFile(path, seedSnapshot(options));
      else loadSnapshot(current, onScalar);
    });
  }

  return asyncSnapshotJson(
    read,
    <T>(edit: (current: string) => SnapshotChange<T>) =>
      withLock(lock, timeout, async () => {
        const { result, snapshot } = edit(await read());
        if (snapshot !== undefined) await replaceFile(path, snapshot);
        return result;
      }),
    onScalar,
  );
}
