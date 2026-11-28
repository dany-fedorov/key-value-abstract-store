import { asyncTree, leaf, syncTree } from '../../src';
import type { Input } from '../../src';

test('nested async views forward one absolute path without opening the view', async () => {
  const calls: unknown[] = [];
  const driver = {
    async inspect(_path: readonly string[]) {
      return { kind: 'missing' } as const;
    },
    async *keys(_path: readonly string[]) {},
    async set(path: readonly string[], node: Input<string, number, string>) {
      calls.push([path, node]);
    },
    async delete(_path: readonly string[]) {
      return false;
    },
  };
  const prefix = ['teams'];
  const view = asyncTree(driver).at(prefix).at(['red']);
  prefix[0] = 'wrong';
  expect(calls).toEqual([]);
  await view.set(['score'], leaf(3));
  expect(calls).toEqual([
    [['teams', 'red', 'score'], { kind: 'leaf', value: 3 }],
  ]);
});

test('sync iteration captures the relative path at the call boundary', () => {
  const view = syncTree({
    inspect: (_path: readonly string[]) => ({ kind: 'missing' } as const),
    *keys(path: readonly string[]) {
      yield* path;
    },
  }).at(['root']);
  const path = ['child'];
  const keys = view.keys(path);
  path.pop();
  expect([...keys]).toEqual(['root', 'child']);
});

test('async inspection and iteration preserve adapter errors', async () => {
  const failure = new Error('adapter unavailable');
  const view = asyncTree({
    async inspect(_path: readonly string[]) {
      throw failure;
    },
    async *keys(_path: readonly string[]) {
      throw failure;
    },
  });
  await expect(view.inspect([])).rejects.toBe(failure);
  await expect(view.keys([])[Symbol.asyncIterator]().next()).rejects.toBe(
    failure,
  );
});

test('an async driver may fail while creating its iterator', async () => {
  const failure = new Error('cannot acquire iterator');
  const view = asyncTree({
    async inspect(_path: readonly string[]) {
      return { kind: 'missing' } as const;
    },
    keys(_path: readonly string[]): AsyncIterable<string> {
      throw failure;
    },
  });
  const keys = view.keys([]);
  await expect(keys[Symbol.asyncIterator]().next()).rejects.toBe(failure);
});
