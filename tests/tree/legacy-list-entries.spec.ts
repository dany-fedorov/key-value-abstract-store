import { KvasMap } from '@core/kvas-map';
import { KvasValueType } from '@core/kvas-types';
import type { KvasTypeParameters } from '@core/kvas-types';
import { KvasInMemoryJsonMap } from '@in-memory-json/kvas-in-memory-json-map';

test('legacy listing exposes entry values in both modes', async () => {
  const map = new KvasInMemoryJsonMap({ data: { a: 'one' } });
  expect(map.listEntries().sync?.()).toEqual([{ key: 'a', value: 'one' }]);
  await expect(map.listEntries().promise()).resolves.toEqual([
    { key: 'a', value: 'one' },
  ]);
});

test('legacy async-only maps read entries asynchronously', async () => {
  class AsyncOnlyMap extends KvasMap<KvasTypeParameters<string, string>> {
    listKeys() {
      return { promise: async () => ['a'] };
    }
    getKey() {
      return {
        promise: async () => ({
          type: KvasValueType.PRIMITIVE,
          value: 'one',
        }),
      };
    }
    setKey() {
      return { promise: async () => ({}) };
    }
    deleteKey() {
      return { promise: async () => ({ found: false }) };
    }
    push() {
      return { promise: async () => ({ key: 'later' }) };
    }
  }
  await expect(new AsyncOnlyMap().listEntries().promise()).resolves.toEqual([
    { key: 'a', value: 'one' },
  ]);
});
