import {
  installPostgresSchema,
  openOrCreatePostgresJsonStore,
} from '../../src';
import type { PostgresPool } from '../../src';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();

function trace() {
  const statements: string[] = [];
  let checkedOut = 0;
  let peak = 0;
  let largestResult = 0;
  const observed: PostgresPool = {
    async connect() {
      const client = await pool.connect();
      checkedOut++;
      peak = Math.max(peak, checkedOut);
      return {
        async query(sql, args) {
          statements.push(sql);
          const result = await client.query(sql, args);
          largestResult = Math.max(largestResult, result.rows?.length ?? 0);
          return result;
        },
        release(error) {
          checkedOut--;
          client.release(error);
        },
      };
    },
  };
  return {
    observed,
    statements,
    active: () => checkedOut,
    peak: () => peak,
    largestResult: () => largestResult,
    reset() {
      statements.length = 0;
      largestResult = 0;
    },
  };
}

test('key iteration releases its snapshot before handing a key to application code', async () => {
  const t = trace();
  const store = await openOrCreatePostgresJsonStore(t.observed, {
    documentId: rootId(),
    seedIfMissing: { a: 1, b: 2 },
  });
  const it = store.childKeys()[Symbol.asyncIterator]();
  try {
    expect((await it.next()).done).toBe(false);
    expect(t.active()).toBe(0);
    await store.set(['c'], 3);
    expect((await it.next()).done).toBe(false);
    expect((await it.next()).done).toBe(true);
  } finally {
    await it.return?.();
  }
});

test('independent handles serialize same-document writes before checking out a client', async () => {
  const t = trace();
  const documentId = rootId();
  const a = await openOrCreatePostgresJsonStore(t.observed, { documentId });
  const b = await openOrCreatePostgresJsonStore(t.observed, { documentId });
  await Promise.all([a.set(['a'], 1), b.set(['b'], 2)]);
  expect(t.peak()).toBe(1);
  expect(await a.readSnapshot()).toEqual({ a: 1, b: 2 });
});

test('a wide replacement batches inserts and object allocation transfers a bounded result', async () => {
  const t = trace();
  const store = await openOrCreatePostgresJsonStore(t.observed, {
    documentId: rootId(),
  });
  t.reset();
  await store.set(
    ['values'],
    Object.fromEntries(Array.from({ length: 150 }, (_, i) => [String(i), i])),
  );
  expect(t.statements.length).toBeLessThan(22);
  t.reset();
  expect(await store.insertChildWithGeneratedKey(['values'], 150)).toBe('150');
  expect(t.largestResult()).toBeLessThan(10);
  await store.delete(['values', '150']);
  expect(await store.insertChildWithGeneratedKey(['values'], 151)).toBe('150');
});

test('deep inspections use a bounded number of query round trips', async () => {
  const t = trace();
  const store = await openOrCreatePostgresJsonStore(t.observed, {
    documentId: rootId(),
  });
  const path = Array.from({ length: 16 }, (_, i) => 'level' + i);
  await store.set(path, 'present');
  t.reset();
  expect(await store.inspectNode(path)).toEqual({
    kind: 'leaf',
    value: 'present',
  });
  expect(t.statements.length).toBeLessThan(8);
});

test('per-handle read limits apply to existing snapshots and selected key lists', async () => {
  const id = rootId();
  const writer = await openOrCreatePostgresJsonStore(pool, {
    documentId: id,
    seedIfMissing: { group: { one: 1, two: 2, three: 3 } },
  });
  const options = { documentId: id, limits: { maxNodes: 2 } };
  const reader = await openOrCreatePostgresJsonStore(pool, options);
  await expect(reader.readSnapshot(['group'])).rejects.toMatchObject({
    name: 'JsonStoreLimitError',
  });
  await expect(
    reader.childKeys(['group'])[Symbol.asyncIterator]().next(),
  ).rejects.toMatchObject({ name: 'JsonStoreLimitError' });
  expect(await writer.readSnapshot(['group', 'one'])).toBe(1);
});

test('long equal-prefix decimal keys allocate and reuse the true maximum', async () => {
  const documentId = rootId();
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId,
  });
  const prefix = '9'.repeat(180);
  await store.set([prefix + '20'], 1);
  await store.set([prefix + '40'], 2);
  await store.set(['0' + prefix + '90'], 3);
  expect(await store.insertChildWithGeneratedKey([], 4)).toBe(prefix + '41');
  const cached = () =>
    pool.query(
      'SELECT segment FROM kvas.long_decimal_maxima WHERE root_id = $1',
      [JSON.stringify(documentId)],
    );
  expect((await cached()).rows).toEqual([
    { segment: JSON.stringify(prefix + '41') },
  ]);
  const peer = await openOrCreatePostgresJsonStore(pool, { documentId });
  await peer.set([prefix + '50'], 5);
  expect((await cached()).rows).toEqual([
    { segment: JSON.stringify(prefix + '50') },
  ]);
  await peer.delete([prefix + '50']);
  expect((await cached()).rows).toEqual([]);
  await store.delete([prefix + '41']);
  await store.delete([prefix + '40']);
  expect(await store.insertChildWithGeneratedKey([], 5)).toBe(prefix + '21');
});

test('snapshot budgets cover persisted UTF-8 data, absolute depth, and logical array length', async () => {
  const documentId = rootId();
  const source = await openOrCreatePostgresJsonStore(pool, {
    documentId,
    seedIfMissing: { a: { b: 'éé' }, list: new Array(4) },
  });
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId,
    limits: { maxBytes: 5, maxDepth: 2, maxArrayLength: 3 },
  });
  await expect(store.readSnapshot(['a', 'b'])).rejects.toMatchObject({
    limit: 'maxBytes',
  });
  await expect(store.inspectNode(['list'])).resolves.toEqual({
    kind: 'branch',
    branchKind: { type: 'array', length: 4 },
  });
  await expect(store.readSnapshot(['list'])).rejects.toMatchObject({
    limit: 'maxArrayLength',
  });
  await expect(store.set(['other', 3], 3)).rejects.toMatchObject({
    limit: 'maxArrayLength',
  });
  expect(await source.readSnapshot(['other'])).toBeUndefined();
  await source.set(['deep'], { nested: { x: 1 } });
  await expect(store.readSnapshot(['deep'])).rejects.toMatchObject({
    limit: 'maxDepth',
  });
});

test('reading with a large byte budget retains typed errors for invalid runtime segments', async () => {
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId: rootId(),
    limits: { maxBytes: 4294967295 },
  });
  expect(await store.inspectNode()).toEqual({
    kind: 'branch',
    branchKind: { type: 'object' },
  });
  const invalid = [BigInt(1)] as unknown as readonly string[];
  await expect(store.inspectNode(invalid)).rejects.toMatchObject({
    name: 'TreePathError',
    reason: 'invalid-segment',
  });
});

test('repeat schema installation preserves the decimal index without issuing index DDL', async () => {
  const t = trace();
  await installPostgresSchema(t.observed);
  const { rows } = await pool.query(
    "SELECT to_regclass('kvas.kvas_decimal_child') IS NOT NULL AS present",
  );
  expect(rows).toEqual([{ present: true }]);
  expect(t.statements.some((sql) => sql.includes('CREATE INDEX'))).toBe(false);
});

test('deep writes resolve and create a mixed path in a bounded number of queries', async () => {
  const t = trace();
  const store = await openOrCreatePostgresJsonStore(t.observed, {
    documentId: rootId(),
    whenScalarBlocksWrite: 'replace',
    seedIfMissing: { items: [false] },
  });
  const path = [
    'items',
    0,
    ...Array.from({ length: 120 }, (_, i) => (i % 2 === 0 ? 'child' : 2)),
  ];
  t.reset();
  await store.set(path, 'created');
  expect(t.statements.length).toBeLessThan(14);
  t.reset();
  await store.set(path, 'updated');
  expect(t.statements.length).toBeLessThan(14);
  expect(await store.readSnapshot(path)).toBe('updated');
  const parent = path.slice(0, -1);
  expect(await store.inspectNode(parent)).toEqual({
    kind: 'branch',
    branchKind: { type: 'array', length: 3 },
  });
  expect(await store.insertChildWithGeneratedKey(parent, 'appended')).toBe(3);
  expect(await store.readSnapshot(parent)).toStrictEqual([
    ,
    ,
    'updated',
    'appended',
  ]);
});

test('enumerating a wide branch uses a bounded number of SQL round trips', async () => {
  const t = trace();
  const store = await openOrCreatePostgresJsonStore(t.observed, {
    documentId: rootId(),
    seedIfMissing: {
      wide: Object.fromEntries(
        Array.from({ length: 20_000 }, (_, index) => ['key-' + index, true]),
      ),
    },
  });
  t.reset();
  const iterator = store.childKeys(['wide'])[Symbol.asyncIterator]();
  try {
    expect((await iterator.next()).done).toBe(false);
    expect(t.active()).toBe(0);
    expect(t.statements.length).toBeLessThanOrEqual(9);
  } finally {
    await iterator.return?.();
  }
});

test('subtree inserts batch across depths and do not echo leaf data', async () => {
  const t = trace();
  const store = await openOrCreatePostgresJsonStore(t.observed, {
    documentId: rootId(),
  });
  let nested: import('../../src').JsonInput = 'deepest';
  for (let depth = 0; depth < 120; depth++) nested = { child: nested };
  t.reset();
  await store.set(['deep'], nested);
  expect(t.statements.length).toBeLessThan(14);
  expect(
    await store.readSnapshot(['deep', ...new Array<string>(120).fill('child')]),
  ).toBe('deepest');

  const wide = Object.fromEntries(
    Array.from({ length: 5000 }, (_, index) => ['k' + index, index]),
  );
  t.reset();
  await store.set(['wide'], wide);
  expect(t.statements.length).toBeLessThan(14);
  expect(t.largestResult()).toBeLessThan(10);
  expect(await store.readSnapshot(['wide', 'k4999'])).toBe(4999);
});

test('a saturated PostgreSQL document rejects writes before reading their payload', async () => {
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId: rootId(),
    maxQueuedWrites: 0,
  });
  const first = store.set(['first'], true);
  try {
    await expect(
      store.set(['queued'], {
        get expensive(): never {
          throw new Error('payload getter was invoked');
        },
      }),
    ).rejects.toThrow('write queue is full');
  } finally {
    await first;
  }
  expect(await store.readSnapshot()).toEqual({ first: true });
});
