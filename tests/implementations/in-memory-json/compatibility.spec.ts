import { KvasValueType } from '@core/kvas-types';
import { KvasInMemoryJsonDataSource } from '@in-memory-json/kvas-in-memory-json-data-source';
import { KvasInMemoryJsonMap } from '@in-memory-json/kvas-in-memory-json-map';
import { KvasInMemoryJsonMapOperations } from '@in-memory-json/kvas-in-memory-json-map-operations';
import type { JsonPrimitive } from '@in-memory-json/kvas-in-memory-json-types';

test('legacy JSON reads use own data properties', () => {
  const prototype = { label: 'inherited' };
  const data = Object.create(prototype) as { label?: string };
  Object.defineProperty(data, 'caption', { get: () => 'computed' });
  const map = new KvasInMemoryJsonMap({ data });

  expect(map.getKey('label').sync?.()).toEqual({
    type: undefined,
    value: undefined,
  });
  expect(map.getKey('caption').sync?.()).toEqual({
    type: undefined,
    value: undefined,
  });
  expect(map.deleteKey('label').sync?.()).toEqual({ found: false });
});

test('legacy JSON writes create own data properties without invoking inherited setters', () => {
  const setter = jest.fn();
  const prototype = Object.defineProperty({}, 'label', { set: setter });
  const data = Object.create(prototype) as Record<string, string>;
  const map = new KvasInMemoryJsonMap({ data });

  map.setKey('label', 'stored').sync?.();
  expect(setter).not.toHaveBeenCalled();
  expect(Object.getOwnPropertyDescriptor(data, 'label')).toEqual({
    configurable: true,
    enumerable: true,
    writable: true,
    value: 'stored',
  });
});

test('legacy array writes keep holes, index-based length, and the length descriptor', () => {
  const data: string[] = [];
  const map = new KvasInMemoryJsonMap<JsonPrimitive>({
    data,
    options: { ignoreIncompatibleHostAndKeyTypes: true },
  });
  map.setKey(2, 'stored').sync?.();
  expect(map.listKeys().sync?.()).toEqual([2]);
  expect(map.deleteKey(2).sync?.()).toEqual({ found: true });
  expect(data.length).toBe(3);
  expect(map.listKeys().sync?.()).toEqual([]);
  map.setKey('length', 1).sync?.();
  expect(data.length).toBe(1);
});

test('legacy sync setters replace an existing branch at the requested path', () => {
  const store = KvasInMemoryJsonDataSource.createSyncDataSource({
    fromJSO: { group: { item: { retained: false }, sibling: true } },
  });

  store.setJSO(['group', 'item'], 'replacement');
  expect(store.getJSO(['group']).prop.value).toEqual({
    item: 'replacement',
    sibling: true,
  });
  expect(store.delete(['group']).found).toBe(true);
  expect(store.getJSO([]).prop.value).toEqual({});
});

test('legacy async deletion removes the addressed branch from its parent', async () => {
  const store =
    await KvasInMemoryJsonDataSource.createAsyncDataSource<JsonPrimitive>({
      fromJSO: { group: { item: { child: true }, sibling: 1 } },
    });

  expect(await store.delete(['group', 'item'])).toEqual({ found: true });
  expect((await store.getJSO(['group'])).prop.value).toEqual({ sibling: 1 });
  expect(await store.delete(['group', 'item'])).toEqual({ found: false });
});

test('legacy JSON conversion stores null as a primitive', async () => {
  const sync = KvasInMemoryJsonDataSource.createSyncDataSource();
  const async = await KvasInMemoryJsonDataSource.createAsyncDataSource();

  sync.setJSO(['value'], null);
  await async.setJSO(['value'], null);
  const expected = {
    path: ['value'],
    type: KvasValueType.PRIMITIVE,
    value: null,
  };
  expect(sync.getJSO(['value']).prop).toEqual(expected);
  expect((await async.getJSO(['value'])).prop).toEqual(expected);
});

test('legacy async writes create missing parents through promise-only operations', async () => {
  class AsyncOnlyOperations extends KvasInMemoryJsonMapOperations<JsonPrimitive> {
    override createMap(
      ...args: Parameters<
        KvasInMemoryJsonMapOperations<JsonPrimitive>['createMap']
      >
    ) {
      return {
        promise: async () => {
          const map = await super.createMap(...args).promise();
          const setKey = map.setKey.bind(map);
          map.setKey = (...args) => ({ promise: setKey(...args).promise });
          return map;
        },
      };
    }
  }
  const store = await KvasInMemoryJsonDataSource.createAsyncDataSource({
    operations: new AsyncOnlyOperations(),
  });

  await store.setJSO(['group', 0, 'item'], 'stored');
  expect((await store.getJSO(['group'])).prop.value).toEqual([
    { item: 'stored' },
  ]);
  await store.setJSO(['group', 0], 'replacement');
  expect((await store.getJSO(['group'])).prop.value).toEqual(['replacement']);
});

test('legacy async push creates a missing collection with promise-only createMap', async () => {
  class AsyncOnlyCreation extends KvasInMemoryJsonMapOperations<JsonPrimitive> {
    override createMap(
      ...args: Parameters<
        KvasInMemoryJsonMapOperations<JsonPrimitive>['createMap']
      >
    ) {
      return { promise: super.createMap(...args).promise };
    }
  }
  const store = await KvasInMemoryJsonDataSource.createAsyncDataSource({
    operations: new AsyncOnlyCreation(),
  });

  expect(await store.pushJSO(['drafts'], 'draft')).toEqual({ key: 0 });
  expect((await store.getJSO(['drafts'])).prop.value).toEqual(['draft']);
});

test('legacy setters respect a read-only own data property', () => {
  const data = Object.defineProperty({}, 'label', {
    configurable: true,
    enumerable: true,
    value: 'read-only',
  }) as Record<string, string>;
  const map = new KvasInMemoryJsonMap({ data });

  expect(() => map.setKey('label', 'changed').sync?.()).toThrow(TypeError);
  expect(data['label']).toBe('read-only');
});
