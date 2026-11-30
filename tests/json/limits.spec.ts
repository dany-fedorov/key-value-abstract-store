import { branch, createMemoryJsonStore, leaf } from '../../src';
import type { JsonObject } from '../../src';

test('a scoped write counts the whole path and subtree toward the depth limit', () => {
  const store = createMemoryJsonStore({ limits: { maxDepth: 3 } });
  const view = store.viewAt(['account']);
  view.set(['settings'], { theme: 'dark' });
  expect(() => view.set(['settings'], { nested: { theme: 'light' } })).toThrow(
    expect.objectContaining({ limit: 'maxDepth', maximum: 3 }),
  );
  expect(store.readSnapshot()).toEqual({
    account: { settings: { theme: 'dark' } },
  });
});

test('a limit applies to tree writes and to separately accumulated snapshot reads', () => {
  const store = createMemoryJsonStore({ limits: { maxNodes: 3 } });
  expect(() =>
    store.tree.set(
      ['wide'],
      branch({ type: 'object' }, [
        ['a', leaf(1)],
        ['b', leaf(2)],
        ['c', leaf(3)],
      ]),
    ),
  ).toThrow(expect.objectContaining({ limit: 'maxNodes', maximum: 3 }));

  store.set(['a'], 1);
  store.set(['b'], 2);
  store.set(['c'], 3);
  expect(() => store.readSnapshot()).toThrow(
    expect.objectContaining({ limit: 'maxNodes', maximum: 3 }),
  );
  expect(store.readSnapshot(['c'])).toBe(3);
});

test('a sparse array cannot be created past the configured length', () => {
  const store = createMemoryJsonStore({ limits: { maxArrayLength: 4 } });
  store.set(['list', 3], 'last');
  expect(() => store.set(['list', 4], 'too far')).toThrow(
    expect.objectContaining({ limit: 'maxArrayLength', maximum: 4 }),
  );
  expect(() => store.insertChildWithGeneratedKey(['list'], 'too far')).toThrow(
    expect.objectContaining({ limit: 'maxArrayLength', maximum: 4 }),
  );
  expect(store.readSnapshot(['list'])).toHaveLength(4);
});

test('byte budgets count UTF-8 data and reject invalid limits on creation', () => {
  expect(() => createMemoryJsonStore({ limits: { maxNodes: 0 } })).toThrow(
    RangeError,
  );
  const store = createMemoryJsonStore({ limits: { maxBytes: 9 } });
  store.set(['a'], 'ééé');
  expect(() => store.set(['a'], 'éééé')).toThrow(
    expect.objectContaining({ limit: 'maxBytes', maximum: 9 }),
  );
  expect(store.readSnapshot(['a'])).toBe('ééé');
});

test('generated object keys must be addressable under the same byte limit', () => {
  const store = createMemoryJsonStore({ limits: { maxBytes: 4 } });
  store.set(['9999'], 1);
  expect(() => store.insertChildWithGeneratedKey([], 2)).toThrow(
    expect.objectContaining({ limit: 'maxBytes', maximum: 4 }),
  );
  expect(store.readSnapshot(['9999'])).toBe(1);
});

test('the logical array limit still allows reading absent indexes', () => {
  const store = createMemoryJsonStore({
    limits: { maxArrayLength: 4 },
    seedIfMissing: { list: ['one'], object: {} },
  });
  expect(store.readSnapshot(['list', 4])).toBeUndefined();
  expect(store.delete(['list', 4])).toBe(false);
  expect(() => store.readSnapshot(['object', 4])).toThrow(
    expect.objectContaining({ reason: 'container-mismatch' }),
  );
});

test('the depth limit can be raised for existing deep documents', () => {
  const depth = 600;
  let seed: JsonObject = {};
  for (let index = 0; index < depth; index++) seed = { child: seed };
  const store = createMemoryJsonStore({
    seedIfMissing: seed,
    limits: { maxDepth: depth },
  });
  const path = Array<string>(depth).fill('child');
  expect(store.inspectNode(path)).toMatchObject({ kind: 'branch' });
  expect(store.readSnapshot(path)).toEqual({});
  expect(() => store.readSnapshot()).not.toThrow();
});
