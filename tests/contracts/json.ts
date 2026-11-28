import {
  branch,
  InvalidNodeError,
  leaf,
  RootMutationError,
  TreePathError,
} from '../../src';
import type { AsyncJsonStore, JsonOptions, SyncJsonStore } from '../../src';

type Store = SyncJsonStore | AsyncJsonStore;

export function jsonContract(
  label: string,
  open: (options?: JsonOptions) => Store | Promise<Store>,
) {
  describe(label, () => {
    test('creates and replaces nested paths through either view', async () => {
      const store = await open();
      const user = store.at(['users']).at(['ada']);
      await user.set(['keep'], 1);
      await user.set(['b', 1, 'c'], 'deep');
      expect(await user.get([])).toStrictEqual({
        keep: 1,
        b: [, { c: 'deep' }],
      });
      await user.tree.set(['b'], leaf('scalar'));
      await user.set(['b', 'nested'], true);
      expect(await user.tree.inspect(['b'])).toEqual({
        kind: 'branch',
        branchKind: { type: 'object' },
      });
      expect(await store.get(['users', 'ada'])).toEqual({
        keep: 1,
        b: { nested: true },
      });
      await store.set(['users'], { ada: { changed: true } });
      expect(await user.get(['changed'])).toBe(true);
      await user.set([], {});
      expect(await user.delete([])).toBe(true);
      expect(await user.delete([])).toBe(false);
      expect(await store.delete([])).toBe(false);
      await expect(
        Promise.resolve().then(() => store.set([], {})),
      ).rejects.toBeInstanceOf(RootMutationError);
      await expect(
        Promise.resolve().then(() => store.set([], Infinity)),
      ).rejects.toBeInstanceOf(RootMutationError);
    });

    test('distinguishes literal keys, null, invalid segments, leaves and absence', async () => {
      const store = await open({
        initial: { '0': 'string', 'a.b/c': {}, '': null },
      });
      expect(await store.get(['0'])).toBe('string');
      expect(await store.get(['a.b/c'])).toEqual({});
      expect(await store.get([''])).toBeNull();
      expect(await store.get(['', 'absent'])).toBeUndefined();
      expect(await store.delete(['', 'absent'])).toBe(false);
      for (const invalid of [0, -1, 1.5, 4294967295]) {
        await expect(
          Promise.resolve().then(() => store.get([invalid])),
        ).rejects.toBeInstanceOf(TreePathError);
      }
      await expect(
        Promise.resolve().then(() => store.get([0, -1])),
      ).rejects.toMatchObject({ path: [0] });
      for await (const key of store.tree.keys(['missing']))
        throw new Error(String(key));
      await expect(
        (async () => {
          for await (const key of store.tree.keys(['0']))
            throw new Error(String(key));
        })(),
      ).rejects.toBeInstanceOf(TreePathError);
    });

    test('appends after trailing holes and allocates object keys independently', async () => {
      const store = await open({ initial: [] });
      await store.set([3], 'deleted');
      expect(await store.delete([3])).toBe(true);
      expect(await store.get([])).toStrictEqual(new Array(4));
      expect(await store.push([], 'kept')).toBe(4);
      await store.set([1], null);
      const keys: number[] = [];
      for await (const key of store.tree.keys([])) keys.push(key as number);
      expect(keys.sort()).toEqual([1, 4]);
      const object = await open();
      expect(await object.push([], 'first')).toBe('0');
      expect(await object.push(['missing'], true)).toBe(0);
      await object.set(['keys'], { '9': null, '10': null, label: null });
      expect(await object.push(['keys'], true)).toBe('11');
    });

    test('detaches initial, input and output values and validates explicit nodes', async () => {
      const initial = { value: { n: 1 } };
      const store = await open({ initial });
      initial.value.n = 2;
      const input = { n: 3 };
      await store.set(['copy'], input);
      await store.push(['array'], input);
      input.n = 4;
      const snapshot = (await store.get(['copy'])) as { n: number };
      snapshot.n = 5;
      const invalid = branch({ type: 'array', length: 1 } as const, [
        [1, leaf(null)],
      ]);
      await expect(
        Promise.resolve().then(() => store.tree.set(['bad'], invalid)),
      ).rejects.toBeInstanceOf(InvalidNodeError);
      expect(await store.get([])).toEqual({
        value: { n: 1 },
        copy: { n: 3 },
        array: [{ n: 3 }],
      });
    });

    test('rejects a blocking scalar in strict mode without editing the root', async () => {
      const store = await open({ initial: { scalar: 1 }, onScalar: 'error' });
      await expect(
        Promise.resolve().then(() => store.set(['scalar', 'a'], true)),
      ).rejects.toMatchObject({ path: ['scalar'] });
      await expect(
        Promise.resolve().then(() => store.push(['scalar'], true)),
      ).rejects.toMatchObject({ path: ['scalar'] });
      expect(await store.get([])).toEqual({ scalar: 1 });
      await store.set(['scalar'], {});
      expect(await store.get(['scalar'])).toEqual({});
    });
  });
}
