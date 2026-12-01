import {
  storageAdapters,
  defineStorageAdapter,
  createMemoryJsonStore,
  createJsonSnapshot,
  createSyncJsonStoreFromSnapshotStorage,
  createAsyncJsonStoreFromSnapshotStorage,
} from '../../src';
import type { SnapshotEdit } from '../../src';

test('an application can open a custom adapter and discover built-ins by format', () => {
  const custom = defineStorageAdapter({
    backend: 'application',
    client: 'js',
    format: 'map-per-branch',
    open: createMemoryJsonStore,
  });
  expect(custom.id).toBe('application_js_map-per-branch');
  expect(
    custom.open({ seedIfMissing: { count: 1 } }).readSnapshot(['count']),
  ).toBe(1);
  for (const [id, adapter] of Object.entries(storageAdapters)) {
    expect(adapter.id).toBe(id);
    expect(id.split('_')).toEqual([
      adapter.backend,
      adapter.client,
      adapter.format,
    ]);
  }
  expect(
    Object.values(storageAdapters)
      .filter((a) => a.format === 'whole-tree-as-json-text')
      .map((a) => a.backend)
      .sort(),
  ).toEqual(['dynamodb', 'file', 'sqlite']);
  expect(
    storageAdapters['memory_js_map-per-branch'].open({}).readSnapshot(),
  ).toEqual({});
  expect(() =>
    defineStorageAdapter({
      backend: 'x_y',
      client: 'js',
      format: 'map',
      open: createMemoryJsonStore,
    }),
  ).toThrow();
});

test('sync and async snapshot storage can share an opaque document without losing holes', async () => {
  let saved = createJsonSnapshot({ seedIfMissing: { items: [null] } });
  function update<T>(edit: SnapshotEdit<T>): T {
    const change = edit(saved);
    if (change.snapshot !== undefined) saved = change.snapshot;
    return change.result;
  }
  const first = createSyncJsonStoreFromSnapshotStorage({
    read: () => saved,
    update,
  });
  const second = createAsyncJsonStoreFromSnapshotStorage({
    read: async () => saved,
    update: async (edit) => update(edit),
  });
  first.set(['items', 2], 'x');
  expect(await second.viewAt(['items']).readSnapshot()).toStrictEqual([
    null,
    ,
    'x',
  ]);
  await expect(second.set(['items', 2, 'nested'], 3)).rejects.toThrow();
  expect(first.readSnapshot(['items', 2])).toBe('x');
});

test('snapshot views reuse a committed tree and keep failed edits out of the cache', async () => {
  let saved = createJsonSnapshot({ seedIfMissing: { 'cache-probe': 0 } });
  let failCommit = false;
  function update<T>(edit: SnapshotEdit<T>): T {
    const change = edit(saved);
    if (failCommit) throw new Error('commit failed');
    if (change.snapshot !== undefined) saved = change.snapshot;
    return change.result;
  }
  const sync = createSyncJsonStoreFromSnapshotStorage({
    read: () => saved,
    update,
  });
  const asyncStore = createAsyncJsonStoreFromSnapshotStorage({
    read: async () => saved,
    update: async (edit) => update(edit),
  });

  const parse = jest.spyOn(JSON, 'parse');
  const parsedSnapshots = () =>
    parse.mock.calls.filter(([text]) => text.includes('"cache-probe"'));
  try {
    sync.set(['cache-probe'], 1);
    parse.mockClear();
    expect(sync.readSnapshot(['cache-probe'])).toBe(1);
    expect(parsedSnapshots()).toHaveLength(0);

    await asyncStore.set(['cache-probe'], 2);
    parse.mockClear();
    expect(await asyncStore.readSnapshot(['cache-probe'])).toBe(2);
    expect(parsedSnapshots()).toHaveLength(0);

    failCommit = true;
    await expect(asyncStore.set(['cache-probe'], 3)).rejects.toThrow(
      'commit failed',
    );
    parse.mockClear();
    expect(await asyncStore.readSnapshot(['cache-probe'])).toBe(2);
    expect(parsedSnapshots()).toHaveLength(0);
  } finally {
    parse.mockRestore();
  }
});

test('compact snapshot writes shrink dense trees and preserve v2 on reopen', () => {
  const sparse = new Array<null>(3);
  sparse[1] = null;
  const initial = {
    numbers: new Array<number>(2000).fill(1),
    ['\u0000\ud800']: sparse,
  };
  const original = createJsonSnapshot({ seedIfMissing: initial });
  let saved = createJsonSnapshot({
    seedIfMissing: initial,
    snapshotFormat: 'compact-v2',
  });
  expect(saved.length).toBeLessThan(original.length / 3);
  const store = createSyncJsonStoreFromSnapshotStorage({
    read: () => saved,
    update(edit) {
      const change = edit(saved);
      if (change.snapshot !== undefined) saved = change.snapshot;
      return change.result;
    },
  });
  expect(store.readSnapshot()).toStrictEqual(initial);
  store.set(['numbers', 0], 2);
  expect(JSON.parse(saved)[0]).toBe(2);
  expect(store.readSnapshot(['numbers', 0])).toBe(2);
});
