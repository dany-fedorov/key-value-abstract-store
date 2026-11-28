import { encodeJson } from '../../src/json/codec';
import { openPostgresReader } from '../../src/postgres/adapter';
import { postgresReader } from '../../src/postgres/read';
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
    const reader = postgresReader(observed, id, 1);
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
      statements.filter((sql) => sql.includes('ORDER BY id LIMIT')).length,
    ).toBeGreaterThan(2);
    expect(statements.every((sql) => !sql.includes('WITH RECURSIVE'))).toBe(
      true,
    );
  } finally {
    await one.end();
  }
});
