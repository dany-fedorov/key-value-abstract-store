import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileCommitError, openFileJson } from '../../src';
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

test('lock cleanup after a missing delete does not report an uncertain write', async () => {
  const store = await openFileJson(join(directory, 'state.json'));
  const fs = require('node:fs/promises') as typeof import('node:fs/promises');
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
    const fs = require('node:fs/promises') as typeof import('node:fs/promises');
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
