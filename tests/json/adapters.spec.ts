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
