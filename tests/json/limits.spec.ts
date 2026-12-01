import {
  branch,
  createAsyncMemoryJsonStore,
  createMemoryJsonStore,
  leaf,
} from '../../src';
import type { JsonBranch, JsonKey, JsonObject, JsonPrimitive } from '../../src';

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

test('scoped subtree replacement keeps every descendant addressable', () => {
  const store = createMemoryJsonStore({ limits: { maxBytes: 8 } });
  const view = store.viewAt(['xxxxx']);
  const subtree = { é: { x: 1 } };
  view.set([], subtree);
  expect(store.readSnapshot(['xxxxx', 'é', 'x'])).toBe(1);

  store.set(['xxxxxx'], 0);
  expect(() => store.viewAt(['xxxxxx']).set([], subtree)).toThrow(
    expect.objectContaining({ limit: 'maxBytes', maximum: 8 }),
  );
  expect(store.readSnapshot(['xxxxxx'])).toBe(0);
});

test('raw async tree writes budget paths through nested arrays', async () => {
  const store = createAsyncMemoryJsonStore({ limits: { maxBytes: 8 } });
  const subtree = branch<JsonKey, JsonPrimitive, JsonBranch>(
    { type: 'array', length: 1 },
    [[0, branch({ type: 'object' }, [['é', leaf(1)]])]],
  );
  await expect(store.tree.set(['xxxxxxx'], subtree)).rejects.toMatchObject({
    limit: 'maxBytes',
    maximum: 8,
  });
  expect(await store.readSnapshot()).toEqual({});

  await store.tree.set(['xxxxxx'], subtree);
  expect(await store.readSnapshot(['xxxxxx', 0, 'é'])).toBe(1);
});

test('generated insertion charges the actual key against descendant paths', () => {
  const store = createMemoryJsonStore({ limits: { maxBytes: 9 } });
  store.set(['aaaa', '9'], 1);
  expect(() =>
    store.tree.push(['aaaa'], branch({ type: 'object' }, [['éé', leaf(1)]])),
  ).toThrow(expect.objectContaining({ limit: 'maxBytes', maximum: 9 }));
  expect(store.push(['aaaa'], 2)).toBe('10');
  expect(store.readSnapshot(['aaaa', '10'])).toBe(2);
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

test('memory key iteration uses tracked byte and count limits after membership edits', () => {
  const store = createMemoryJsonStore({ limits: { maxNodes: 2, maxBytes: 8 } });
  store.set(['é'], 1);
  store.set(['x'], 2);
  const stringify = jest.spyOn(JSON, 'stringify');
  try {
    const keys = store.childKeys()[Symbol.iterator]();
    expect(keys.next()).toEqual({ value: 'é', done: false });
    expect(stringify).not.toHaveBeenCalled();
    keys.return?.();
  } finally {
    stringify.mockRestore();
  }
  store.set(['extra'], 3);
  expect(() => store.childKeys()).toThrow(
    expect.objectContaining({ limit: 'maxNodes' }),
  );
  store.delete(['x']);
  expect(() => store.childKeys()).toThrow(
    expect.objectContaining({ limit: 'maxBytes' }),
  );
  store.delete(['é']);
  expect([...store.childKeys()]).toEqual(['extra']);
});

test('successful deep JSON traversals do not copy path prefixes', () => {
  const store = createMemoryJsonStore();
  const path = Array.from(
    { length: 64 },
    (_, index) => 'depth-marker-' + index,
  );
  const slice = Array.prototype.slice;
  let prefixes = 0;
  const observer = jest
    .spyOn(Array.prototype, 'slice')
    .mockImplementation(function (
      this: unknown[],
      start?: number,
      end?: number,
    ) {
      if (start === 0 && end !== undefined && this[0] === path[0]) prefixes++;
      return slice.call(this, start, end);
    });
  try {
    store.set(path, true);
    expect(store.inspectNode(path)).toEqual({ kind: 'leaf', value: true });
    expect(prefixes).toBe(0);
  } finally {
    observer.mockRestore();
  }
  const parent = path.slice(0, -2);
  expect(() => store.inspectNode([...parent, 0, 'ignored'])).toThrow(
    expect.objectContaining({
      reason: 'container-mismatch',
      failingPath: [...parent, 0],
    }),
  );
});

test('JSON write and key budgets do not stringify keys or string leaves', () => {
  const store = createMemoryJsonStore();
  const stringify = jest.spyOn(JSON, 'stringify');
  const key = 'sizing-test-🦊';
  const value = 'sizing-test-\u0000\ud800\n';
  try {
    store.set([key], value);
    expect(store.readSnapshot([key])).toBe(value);
    expect([...store.childKeys()]).toEqual([key]);
    expect(
      stringify.mock.calls.filter(
        ([input]) => input === key || input === value,
      ),
    ).toHaveLength(0);
  } finally {
    stringify.mockRestore();
  }
});
