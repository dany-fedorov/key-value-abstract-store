import { constants, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import fs = require('node:fs/promises');
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FileCommitError,
  openFileJson,
  openOrCreateFileJsonStore,
  StoreFormatError,
} from '../../src';
import { jsonContract } from '../contracts/json';

let directory: string;
let nextFile = 0;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'kvas-file-'));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

jsonContract('filesystem', (options) =>
  openFileJson(join(directory, `root-${nextFile++}.json`), options),
);

test('independent opens share committed sibling writes and distinct push keys', async () => {
  const path = join(directory, 'state.json');
  const left = await openFileJson(path);
  const right = await openFileJson(path, { initial: { ignored: true } });
  await Promise.all([
    left.set(['shared', 'left'], 1),
    right.set(['shared', 'right'], 2),
  ]);
  const keys = await Promise.all([
    left.push(['queue'], 'left'),
    right.push(['queue'], 'right'),
  ]);
  const reopened = await openFileJson(path);
  expect(await reopened.get(['shared'])).toEqual({ left: 1, right: 2 });
  expect(new Set(keys)).toEqual(new Set([0, 1]));
  expect(await reopened.get(['queue', keys[0]!])).toBe('left');
  expect(await reopened.get(['queue', keys[1]!])).toBe('right');
});

test('busy locks and malformed snapshots leave the file intact', async () => {
  const path = join(directory, 'state.json');
  const store = await openFileJson(path, { lockTimeoutMs: 0 });
  await mkdir(path + '.kvas-lock');
  await expect(store.set(['busy'], 1)).rejects.toThrow(/lock/i);
  expect(await store.delete([])).toBe(false);
  expect(await store.get([])).toEqual({});

  const damaged = join(directory, 'damaged.json');
  await writeFile(damaged, 'broken snapshot');
  await expect(openFileJson(damaged)).rejects.toThrow(/snapshot/i);
  expect(await readFile(damaged, 'utf8')).toBe('broken snapshot');
});

test('snapshot reads validate the opened descriptor before reading', async () => {
  const path = join(directory, 'state.json');
  const store = await openFileJson(path, { initial: { value: 1 } });
  const resolved = await realpath(path);
  const open = fs.open;
  const directoryStats = await fs.stat(directory);
  const opened = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (args[0] === resolved) {
      jest.spyOn(handle, 'stat').mockResolvedValue(directoryStats);
    }
    return handle;
  });
  try {
    await expect(store.get(['value'])).rejects.toBeInstanceOf(StoreFormatError);
  } finally {
    opened.mockRestore();
  }
});

test('snapshot reads use non-following and nonblocking flags where available', async () => {
  const path = join(directory, 'state.json');
  const store = await openFileJson(path, { initial: { value: 1 } });
  const resolved = await realpath(path);
  const opened = jest.spyOn(fs, 'open');
  try {
    await expect(store.get(['value'])).resolves.toBe(1);
    expect(opened).toHaveBeenCalledWith(
      resolved,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
  } finally {
    opened.mockRestore();
  }
});

test('oversized file snapshots are rejected before any file contents are read', async () => {
  const path = join(directory, 'state.json');
  const store = await openOrCreateFileJsonStore(path, {
    seedIfMissing: { value: 1 },
    limits: { maxBytes: 128 },
  });
  const resolved = await realpath(path);
  const snapshot = await readFile(path, 'utf8');
  await writeFile(path, snapshot.padEnd(129));
  const open = fs.open;
  let read: jest.SpyInstance | undefined;
  const opened = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (args[0] === resolved) {
      read = jest.spyOn(handle, 'read');
    }
    return handle;
  });
  try {
    await expect(store.get([])).rejects.toMatchObject({
      name: 'JsonStoreLimitError',
    });
    expect(read).not.toHaveBeenCalled();
  } finally {
    opened.mockRestore();
  }
});

test('file reads enforce the byte limit when descriptor size underreports content', async () => {
  const path = join(directory, 'state.json');
  const store = await openOrCreateFileJsonStore(path, {
    seedIfMissing: { value: 1 },
    limits: { maxBytes: 128 },
  });
  const resolved = await realpath(path);
  const originalStats = await fs.stat(path);
  const snapshot = await readFile(path, 'utf8');
  await writeFile(path, snapshot.padEnd(128));
  await expect(store.get(['value'])).resolves.toBe(1);
  await writeFile(path, snapshot.padEnd(1024));

  const open = fs.open;
  let read: jest.SpyInstance<Promise<{ bytesRead: number }>> | undefined;
  const opened = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (args[0] === resolved) {
      jest.spyOn(handle, 'stat').mockResolvedValue(originalStats);
      read = jest.spyOn(handle, 'read');
    }
    return handle;
  });
  try {
    await expect(store.get([])).rejects.toMatchObject({
      name: 'JsonStoreLimitError',
    });
    const reads = await Promise.all(
      read!.mock.results.map(({ value }) => value),
    );
    expect(reads.reduce((total, { bytesRead }) => total + bytesRead, 0)).toBe(
      129,
    );
  } finally {
    opened.mockRestore();
  }
});

test('lock cleanup after a missing delete does not report an uncertain write', async () => {
  const store = await openFileJson(join(directory, 'state.json'));
  const original = fs.rmdir;
  const failure = new Error('lock release failed');
  const failing = jest
    .spyOn(fs, 'rmdir')
    .mockImplementation(async (...args) => {
      await original(...args);
      throw failure;
    });
  try {
    await expect(store.delete(['absent'])).rejects.toBe(failure);
    expect(await store.get([])).toEqual({});
  } finally {
    failing.mockRestore();
  }
});

const testDirectorySync = process.platform === 'win32' ? test.skip : test;
testDirectorySync(
  'a failure after rename surfaces an uncertain commit with the new snapshot visible',
  async () => {
    const path = join(directory, 'state.json');
    const store = await openFileJson(path);
    const parent = await realpath(directory);
    const original = fs.open;
    const failing = jest.spyOn(fs, 'open').mockImplementation((...args) => {
      if (args[0] === parent)
        return Promise.reject(new Error('directory sync denied'));
      return original(...args);
    });
    try {
      await expect(store.push(['queue'], 'once')).rejects.toBeInstanceOf(
        FileCommitError,
      );
      expect(await store.get(['queue'])).toEqual(['once']);
    } finally {
      failing.mockRestore();
    }
  },
);

test('same-process writers acquire the filesystem lock once per write', async () => {
  const path = join(directory, 'queued.json');
  const left = await openFileJson(path);
  const right = await openFileJson(path);
  const lockPath = (await realpath(path)) + '.kvas-lock';
  const attempts = jest.spyOn(fs, 'mkdir');
  try {
    const keys = await Promise.all(
      Array.from({ length: 24 }, (_, index) =>
        (index % 2 ? left : right).insertChildWithGeneratedKey(
          ['items'],
          index,
        ),
      ),
    );
    expect(keys).toEqual(Array.from({ length: 24 }, (_, index) => index));
    expect(
      attempts.mock.calls.filter(([target]) => target === lockPath),
    ).toHaveLength(24);
  } finally {
    attempts.mockRestore();
  }
});

test('regular megabyte snapshots are read with a descriptor-sized buffer', async () => {
  const path = join(directory, 'large.json');
  const payload = '🦊'.repeat(256_000);
  const store = await openOrCreateFileJsonStore(path, {
    seedIfMissing: { payload },
  });
  const canonical = await realpath(path);
  const reads: jest.SpyInstance[] = [];
  const open = fs.open;
  const opened = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (args[0] === canonical) reads.push(jest.spyOn(handle, 'read'));
    return handle;
  });
  try {
    expect(await store.readSnapshot(['payload'])).toBe(payload);
    expect(reads).toHaveLength(1);
    expect(reads[0]?.mock.calls.length).toBeLessThanOrEqual(3);
  } finally {
    opened.mockRestore();
  }
});
