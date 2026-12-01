import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import {
  DocumentMissingError,
  openPostgresMappedColumns,
  storageAdapters,
  StoreFormatError,
  TreePathError,
} from '../../src';
import type { PostgresMappedColumnsOptions } from '../../src';

const connectionString = process.env['KVAS_TEST_DATABASE_URL'];
if (!connectionString) throw new Error('Set KVAS_TEST_DATABASE_URL');
const pool = new Pool({ connectionString });
const schema = 'mapped_' + randomUUID().replace(/-/g, '');
const relation = `"${schema}"."Contact Book"`;
const keyValue = "ada' OR true --";
const options: PostgresMappedColumnsOptions = {
  schema,
  table: 'Contact Book',
  keyColumn: 'user.id',
  keyValue,
  columns: [
    { path: ['profile', 'name'], column: 'display"name', type: 'text' },
    { path: ['profile', 'age'], column: 'age', type: 'integer' },
    { path: ['active'], column: 'active', type: 'boolean' },
  ],
};

beforeAll(async () => {
  await pool.query(`CREATE SCHEMA "${schema}"`);
  await pool.query(`CREATE TABLE ${relation} (
    "user.id" text PRIMARY KEY, "display""name" text, age integer CHECK (age >= 0),
    active boolean NOT NULL DEFAULT false, other text DEFAULT 'app-owned')`);
});
beforeEach(async () => {
  await pool.query(`TRUNCATE TABLE ${relation}`);
  await pool.query(
    `INSERT INTO ${relation} ("user.id", age) VALUES ($1, 41), ('other', 17)`,
    [keyValue],
  );
});
afterAll(async () => {
  try {
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  } finally {
    await pool.end();
  }
});

async function collect(keys: AsyncIterable<string>) {
  const result = [];
  for await (const key of keys) result.push(key);
  return result.sort();
}

test('projects existing rows as live readable trees, including nullable columns', async () => {
  const { tree } = storageAdapters['postgres_pg_paths-mapped-to-columns'].open({
    pool,
    ...options,
  });
  const profile = tree.viewAt(['profile']);
  expect(await tree.inspectNode()).toEqual({
    kind: 'branch',
    branchKind: 'object',
  });
  expect(await collect(tree.childKeys())).toEqual(['active', 'profile']);
  expect(await collect(profile.childKeys())).toEqual(['age', 'name']);
  expect(await profile.inspectNode(['name'])).toEqual({
    kind: 'leaf',
    value: null,
  });
  expect(await tree.inspectNode(['active'])).toEqual({
    kind: 'leaf',
    value: false,
  });
  expect(await profile.inspectNode(['age', 'unmapped'])).toEqual({
    kind: 'missing',
  });
  expect(await collect(tree.childKeys(['other']))).toEqual([]);
  await expect(collect(profile.childKeys(['name']))).rejects.toMatchObject({
    reason: 'not-a-branch',
  });
  expect(tree).not.toHaveProperty('set');
  expect(profile).not.toHaveProperty('delete');
  await pool.query(`DELETE FROM ${relation} WHERE "user.id" = $1`, [keyValue]);
  expect(await tree.inspectNode()).toEqual({ kind: 'missing' });
  expect(await profile.inspectNode(['name'])).toEqual({ kind: 'missing' });
  expect(await collect(profile.childKeys())).toEqual([]);
  expect(await collect(profile.childKeys(['name']))).toEqual([]);
});

test('updates selected mapped columns and preserves unrelated columns and rows', async () => {
  const mapped = openPostgresMappedColumns(pool, options);
  const name = "O'Brien; --";
  await mapped.setColumns([
    { path: ['profile', 'name'], value: name },
    { path: ['active'], value: true },
  ]);
  await mapped.setColumn(['profile', 'age'], null);
  expect(
    (
      await pool.query(
        `SELECT "display""name" AS name, age, active, other FROM ${relation} ORDER BY "user.id"`,
      )
    ).rows,
  ).toEqual([
    { name, age: null, active: true, other: 'app-owned' },
    { name: null, age: 17, active: false, other: 'app-owned' },
  ]);
  await expect(
    mapped.setColumns([
      { path: ['profile', 'name'], value: 'invalid' },
      { path: ['profile', 'age'], value: -1 },
    ]),
  ).rejects.toMatchObject({ code: '23514' });
  expect(await mapped.tree.inspectNode(['profile', 'name'])).toEqual({
    kind: 'leaf',
    value: name,
  });
  const missing = openPostgresMappedColumns(pool, {
    ...options,
    keyValue: 'missing',
  });
  await expect(missing.setColumn(['active'], true)).rejects.toBeInstanceOf(
    DocumentMissingError,
  );
  expect(await missing.tree.inspectNode()).toEqual({ kind: 'missing' });
});

test('rejects unrepresentable writes and ambiguous mappings', async () => {
  const mapped = openPostgresMappedColumns(pool, options);
  await expect(mapped.setColumn(['profile'], 'x')).rejects.toBeInstanceOf(
    TreePathError,
  );
  await expect(mapped.setColumn(['other'], 'x')).rejects.toBeInstanceOf(
    TreePathError,
  );
  await expect(mapped.setColumn(['profile', 'age'], '10')).rejects.toThrow();
  await expect(mapped.setColumn(['profile', 'age'], 2 ** 31)).rejects.toThrow();
  await expect(
    mapped.setColumn(['profile', 'name'], '\ud800'),
  ).rejects.toThrow();
  await expect(
    mapped.setColumns([
      { path: ['active'], value: true },
      { path: ['active'], value: false },
    ]),
  ).rejects.toThrow();
  expect(await mapped.tree.inspectNode(['profile', 'age'])).toEqual({
    kind: 'leaf',
    value: 41,
  });

  for (const extra of [
    { path: ['profile'], column: 'new' },
    { path: ['profile', 'name', 'sub'], column: 'new' },
    { path: ['active'], column: 'new' },
    { path: [], column: 'new' },
    { path: ['key'], column: 'user.id' },
    { path: ['alias'], column: 'age' },
    { path: ['bad'], column: 'a'.repeat(64) },
  ]) {
    expect(() =>
      openPostgresMappedColumns(pool, {
        ...options,
        columns: [...options.columns, { ...extra, type: 'text' }],
      }),
    ).toThrow();
  }
});

test('rejects ambiguous row selection without committing multirow updates', async () => {
  const mapped = openPostgresMappedColumns(pool, {
    ...options,
    keyColumn: 'other',
    keyValue: 'app-owned',
  });
  await expect(mapped.tree.inspectNode()).rejects.toBeInstanceOf(
    StoreFormatError,
  );
  await expect(mapped.setColumn(['active'], true)).rejects.toBeInstanceOf(
    StoreFormatError,
  );
  expect(
    (await pool.query(`SELECT DISTINCT active FROM ${relation}`)).rows,
  ).toEqual([{ active: false }]);
});

test('rolls back when the application column has an incompatible SQL type', async () => {
  const wrong = openPostgresMappedColumns(pool, {
    ...options,
    columns: [{ path: ['age'], column: 'age', type: 'text' }],
  });
  await expect(wrong.tree.inspectNode(['age'])).rejects.toBeInstanceOf(
    StoreFormatError,
  );
  await expect(wrong.setColumn(['age'], '27')).rejects.toBeInstanceOf(
    StoreFormatError,
  );
  expect(
    (
      await pool.query(`SELECT age FROM ${relation} WHERE "user.id" = $1`, [
        keyValue,
      ])
    ).rows,
  ).toEqual([{ age: 41 }]);
});

test('mapped columns can be read together in requested order', async () => {
  const store = openPostgresMappedColumns(pool, options);
  await expect(
    store.readColumns([['active'], ['profile', 'name'], ['profile', 'age']]),
  ).resolves.toEqual([false, null, 41]);
  await expect(store.readColumns([['profile']])).rejects.toBeInstanceOf(
    TreePathError,
  );
  const missing = openPostgresMappedColumns(pool, {
    ...options,
    keyValue: 'unknown',
  });
  await expect(missing.readColumns([['active']])).resolves.toBeUndefined();
});

test('writes validate native text columns without echoing the updated value', async () => {
  let returned: Record<string, unknown>[] = [];
  const observed = {
    async connect() {
      const client = await pool.connect();
      return {
        release: client.release.bind(client),
        async query(sql: string, values?: unknown[]) {
          const result = await client.query(sql, values);
          if (sql.includes('UPDATE')) returned = result.rows;
          return result;
        },
      };
    },
  };
  const store = openPostgresMappedColumns(observed, options);
  const text = 'x'.repeat(500_000);
  await store.setColumn(['profile', 'name'], text);
  expect(returned).toHaveLength(1);
  expect(JSON.stringify(returned).length).toBeLessThan(256);
  expect(await store.tree.inspectNode(['profile', 'name'])).toEqual({
    kind: 'leaf',
    value: text,
  });
});
