import { createMemoryJsonStore } from '../../src';

test('repeated object pushes avoid scanning sibling keys', () => {
  const store = createMemoryJsonStore({
    seedIfMissing: {
      items: Object.fromEntries(
        Array.from({ length: 500 }, (_, index) => [String(index), index]),
      ),
    },
  });
  const keys = jest.spyOn(Map.prototype, 'keys');
  let generated: unknown;
  let scans: number;
  try {
    generated = Array.from({ length: 12 }, () => store.push(['items'], true));
    scans = keys.mock.calls.length;
  } finally {
    keys.mockRestore();
  }
  expect(generated).toEqual(
    Array.from({ length: 12 }, (_, index) => String(500 + index)),
  );
  expect(scans).toBe(0);
});

test('repeated deletes of the maximum need only one index build and explicit keys update allocation', () => {
  const store = createMemoryJsonStore({
    seedIfMissing: { items: { '02': -1, '9': 1, '10': 2, '900': 3 } },
  });
  store.set(['items', '999'], 4);
  expect(store.push(['items'], 'above explicit maximum')).toBe('1000');
  store.delete(['items', '10']);
  store.delete(['items', '999']);
  store.delete(['items', '1000']);

  const keys = jest.spyOn(Map.prototype, 'keys');
  let generated: unknown;
  let scans: number;
  try {
    generated = Array.from({ length: 12 }, (_, index) => {
      const key = store.push(['items'], index);
      store.delete(['items', key]);
      return key;
    });
    scans = keys.mock.calls.length;
  } finally {
    keys.mockRestore();
  }
  expect(generated).toEqual(new Array<string>(12).fill('901'));
  expect(scans).toBe(1);
  expect(store.readSnapshot(['items', '900'])).toBe(3);
});

test('replacing or recreating a subtree starts allocation from its own keys', () => {
  const store = createMemoryJsonStore({
    seedIfMissing: { items: { '80': true } },
    whenScalarBlocksWrite: 'replace',
  });
  const items = store.viewAt(['items']);
  expect(items.push([], 'initial')).toBe('81');
  items.set([], { '01': true, label: 'ignored' });
  expect(items.push([], 'replaced')).toBe('0');
  items.set([], true);
  expect(items.push([], 'array')).toBe(0);
  items.delete([0]);
  expect(items.push([], 'after-hole')).toBe(1);
  items.delete([]);
  items.set(['4'], 'recreated');
  expect(items.push([], 'object')).toBe('5');
});

test('an invalid insertion leaves a long decimal allocation unchanged', () => {
  const maximum = '8' + '9'.repeat(255);
  const next = '9' + '0'.repeat(255);
  const store = createMemoryJsonStore({
    seedIfMissing: { items: { [maximum]: 1, ['9'.repeat(255)]: 2 } },
    limits: { maxDepth: 3 },
  });
  expect(() => store.push(['items'], { one: { two: 3 } })).toThrow(
    expect.objectContaining({ limit: 'maxDepth' }),
  );
  expect(store.push(['items'], 'accepted')).toBe(next);
  expect(store.readSnapshot(['items', maximum])).toBe(1);
  expect(store.readSnapshot(['items', next])).toBe('accepted');
  store.set(['items'], { ['9'.repeat(256)]: 1 });
  expect(store.push(['items'], 2)).toBe('1' + '0'.repeat(256));
});
