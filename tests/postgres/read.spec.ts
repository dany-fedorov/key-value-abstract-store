import { encodeJson } from '../../src/json/codec';
import { openOrCreatePostgresJsonStore, StoreFormatError } from '../../src';
import { openPostgresReader } from '../../src/implementations/postgres_pg_row-per-node';
import { postgresReader } from '../../src/implementations/postgres/read';
import { Pool } from 'pg';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();

test('reopen preserves a sparse initial array and never replaces the first seed', async () => {
  const id = rootId();
  const seed = new Array(3);
  seed[1] = null;
  const reader = await openPostgresReader(pool, id, { initial: seed });
  expect(await reader.inspect([])).toEqual({
    kind: 'branch',
    branchKind: { type: 'array', length: 3 },
  });
  const reopened = await openPostgresReader(pool, id, {
    initial: { wrong: true },
  });
  expect(await reopened.readSubtree([])).toEqual(encodeJson(seed));
  const keys = [];
  for await (const key of reopened.keys([])) keys.push(key);
  expect(keys).toEqual([1]);
});

test('roots isolate identical paths from each other', async () => {
  const left = await openPostgresReader(pool, rootId(), {
    initial: { a: 'left' },
  });
  const right = await openPostgresReader(pool, rootId(), {
    initial: { a: 'right' },
  });
  expect(await left.inspect(['a'])).toEqual({ kind: 'leaf', value: 'left' });
  expect(await right.inspect(['a'])).toEqual({ kind: 'leaf', value: 'right' });
});

test('reports malformed persisted payloads and child keys as store format errors', async () => {
  const id = rootId();
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId: id,
    seedIfMissing: { items: [1] },
  });
  const key = JSON.stringify(id);
  await pool.query(
    "UPDATE kvas.nodes SET payload = '{}' WHERE root_id = $1 AND tag = 'leaf'",
    [key],
  );
  await expect(store.inspectNode(['items', 0])).rejects.toBeInstanceOf(
    StoreFormatError,
  );
  await pool.query(
    "UPDATE kvas.nodes SET segment = 'null' WHERE root_id = $1 AND tag = 'leaf'",
    [key],
  );
  const keys = store.childKeys(['items']);
  await expect(keys[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(
    StoreFormatError,
  );
});

test('root IDs retain distinct arbitrary JavaScript string values', async () => {
  const prefix = rootId();
  const first = await openPostgresReader(pool, rootId(prefix + '\uD800'), {
    initial: { first: true },
  });
  const second = await openPostgresReader(pool, rootId(prefix + '\uFFFD'), {
    initial: { second: true },
  });
  const third = await openPostgresReader(pool, rootId(prefix + '\0'), {
    initial: { third: true },
  });
  expect(await first.readSubtree([])).toEqual(encodeJson({ first: true }));
  expect(await second.readSubtree([])).toEqual(encodeJson({ second: true }));
  expect(await third.readSubtree([])).toEqual(encodeJson({ third: true }));
});

test('paged keys use the same numeric order as the bigint cursor', async () => {
  const id = rootId();
  await openPostgresReader(pool, id);
  const storedId = JSON.stringify(id);
  const offset = BigInt('0x' + id.slice(0, 8));
  const firstId = String(BigInt('900000000000000000') + offset);
  const secondId = String(BigInt('1000000000000000000') + offset);
  await pool.query(
    `
    INSERT INTO kvas.nodes (id, root_id, parent_id, segment, tag)
    OVERRIDING SYSTEM VALUE
    SELECT ids.id, node.root_id, node.id, ids.segment, 'object'
    FROM kvas.nodes node
    CROSS JOIN (VALUES ($2::bigint, '"first"'), ($3::bigint, '"second"')) ids(id, segment)
    WHERE node.root_id = $1 AND node.parent_id IS NULL
  `,
    [storedId, firstId, secondId],
  );
  const reader = postgresReader(pool, storedId, 1);
  const keys = [];
  for await (const key of reader.keys([])) keys.push(key);
  expect(keys).toEqual(['first', 'second']);
});

test('branch reads stay shallow and paged keys release their client on early return', async () => {
  const id = rootId();
  await openPostgresReader(pool, id, {
    initial: { group: { first: 'x'.repeat(10000), second: null } },
  });
  const one = new Pool({
    connectionString: pool.options.connectionString,
    max: 1,
    connectionTimeoutMillis: 1000,
  });
  const statements: string[] = [];
  const observed = {
    async connect() {
      const client = await one.connect();
      return {
        query(sql: string, args?: unknown[]) {
          statements.push(sql);
          return client.query(sql, args);
        },
        release: client.release.bind(client),
      };
    },
  };
  try {
    const reader = postgresReader(observed, JSON.stringify(id), 1);
    expect(await reader.inspect(['group'])).toEqual({
      kind: 'branch',
      branchKind: { type: 'object' },
    });
    const names: Array<string | number> = [];
    for await (const key of reader.keys(['group'])) names.push(key);
    expect(names.sort()).toEqual(['first', 'second']);
    for await (const _key of reader.keys(['group'])) break;
    expect((await one.query('SELECT 1 AS alive')).rows[0]).toEqual({
      alive: 1,
    });
    expect(
      statements.filter((sql) => sql.includes('ORDER BY nodes.id LIMIT'))
        .length,
    ).toBeGreaterThan(2);
    expect(
      statements.every((sql) => !sql.includes('WITH RECURSIVE subtree')),
    ).toBe(true);
  } finally {
    await one.end();
  }
});

test('subtree hydration can use point lookups by globally unique node IDs', async () => {
  const documentId = rootId();
  await openOrCreatePostgresJsonStore(pool, {
    documentId,
    seedIfMissing: { group: { first: 1, second: 2 } },
  });
  const observed = {
    async connect() {
      const client = await pool.connect();
      return {
        release: client.release.bind(client),
        async query(sql: string, args?: unknown[]) {
          if (sql.includes('WITH RECURSIVE subtree')) {
            const plan = await client.query(
              'EXPLAIN (FORMAT JSON) ' + sql,
              args,
            );
            const top = plan.rows[0]?.['QUERY PLAN'][0].Plan;
            function pointLookups(node: {
              'Index Name'?: string;
              'Index Cond'?: string;
              Plans?: typeof node[];
            }): string[] {
              const probes = /= bounded(?:_\d+)?\.id/.test(
                node['Index Cond'] ?? '',
              )
                ? [node['Index Name'] ?? 'unknown']
                : [];
              return probes.concat((node.Plans ?? []).flatMap(pointLookups));
            }
            expect(pointLookups(top)).toEqual(['nodes_pkey', 'nodes_pkey']);
          }
          return client.query(sql, args);
        },
      };
    },
  };
  const reader = postgresReader(observed, JSON.stringify(documentId));
  expect(await reader.readSubtree(['group'])).toEqual(
    encodeJson({ first: 1, second: 2 }),
  );
});
