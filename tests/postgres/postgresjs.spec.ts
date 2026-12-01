import postgres from 'postgres';
import { PostgresCommitError, storageAdapters } from '../../src';
import { openOrCreatePostgresJsonStore } from '../../src/implementations/postgres_pg_row-per-node';
import {
  installPostgresJsSchema,
  openPostgresJsNodeRows,
} from '../../src/implementations/postgres_postgresjs_row-per-node';
import type { PostgresJsSql } from '../../src/implementations/postgres/session';
import { jsonContract } from '../contracts/json';
import { postgresFixture } from './fixture';

const connectionString = process.env['KVAS_TEST_DATABASE_URL'];
if (!connectionString) throw new Error('Set KVAS_TEST_DATABASE_URL');
const url = new URL(connectionString);
const socketHost = url.searchParams.get('host');
url.searchParams.delete('host');
const sql = postgres(url.href, {
  ...(socketHost && { host: socketHost }),
  max: 1,
  onnotice: () => undefined,
});
beforeAll(() => installPostgresJsSchema(sql));
afterAll(() => sql.end());
const { pool, rootId } = postgresFixture();

jsonContract('Postgres.js node rows', (options) =>
  openPostgresJsNodeRows(sql, {
    documentId: rootId(),
    seedIfMissing: options?.initial,
    whenScalarBlocksWrite: options?.onScalar === 'error' ? 'reject' : 'replace',
  }),
);

test('pg and Postgres.js read and update the same row tree', async () => {
  const documentId = rootId();
  const key = 'quote", brace{, slash\\, nul\0';
  const sparse = new Array<boolean | null>(3);
  sparse[1] = null;
  sparse[2] = true;
  const left = await storageAdapters['postgres_postgresjs_row-per-node'].open({
    sql,
    documentId,
    seedIfMissing: { [key]: sparse },
  });
  const right = await storageAdapters['postgres_pg_row-per-node'].open({
    pool,
    documentId,
  });
  expect(await right.readSnapshot([key])).toStrictEqual([, null, true]);
  await right.set([key, 0], 'pg');
  const generated = await Promise.all([
    left.insertChildWithGeneratedKey([key], 'postgres.js'),
    right.insertChildWithGeneratedKey([key], 'pg'),
  ]);
  expect(new Set(generated)).toEqual(new Set([3, 4]));
  expect(await left.readSnapshot([key, 0])).toBe('pg');
  expect(await right.readSnapshot([key, generated[0]!])).toBe('postgres.js');
});

test('a failed seed rolls back the inserted root and releases the single connection', async () => {
  const documentId = rootId();
  const failure = new Error('seed unavailable');
  await expect(
    openPostgresJsNodeRows(sql, {
      documentId,
      get seedIfMissing(): never {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);

  const store = await openPostgresJsNodeRows(sql, {
    documentId,
    seedIfMissing: { after: 2 },
  });
  expect(await store.readSnapshot()).toEqual({ after: 2 });
});

test('a lost commit acknowledgement reports an unknown outcome without repeating the append', async () => {
  let loseAcknowledgement = false;
  const unreliable: PostgresJsSql = {
    options: sql.options,
    async begin(options, run) {
      await sql.begin(options, run);
      if (loseAcknowledgement) throw new Error('commit acknowledgement lost');
    },
  };
  const documentId = rootId();
  const store = await openPostgresJsNodeRows(unreliable, {
    documentId,
    seedIfMissing: [],
  });
  loseAcknowledgement = true;
  await expect(
    store.insertChildWithGeneratedKey([], 'once'),
  ).rejects.toBeInstanceOf(PostgresCommitError);
  const observer = await openOrCreatePostgresJsonStore(pool, { documentId });
  expect(await observer.readSnapshot()).toEqual(['once']);
});

test.each<[string, postgres.Options<Record<string, postgres.PostgresType>>]>([
  ['camel case', { transform: postgres.camel }],
  ['transformed values', { transform: { value: { from: () => null } } }],
  ['transformed rows', { transform: { row: { from: () => ({}) } } }],
  ['disabled array type discovery', { fetch_types: false }],
  [
    'custom text parser',
    {
      types: {
        text: { from: [25], to: 25, parse: () => 'wrong', serialize: String },
      },
    },
  ],
])(
  'rejects %s before installing the schema or opening a store',
  async (_name, options) => {
    const altered = postgres(url.href, {
      ...(socketHost && { host: socketHost }),
      ...options,
    });
    try {
      await expect(installPostgresJsSchema(altered)).rejects.toThrow(
        /Postgres\.js/,
      );
      await expect(
        openPostgresJsNodeRows(altered, { documentId: rootId() }),
      ).rejects.toThrow(/Postgres\.js/);
    } finally {
      await altered.end();
    }
  },
);

test('outgoing-only column transforms preserve the stored array length', async () => {
  const outgoing = postgres(url.href, {
    ...(socketHost && { host: socketHost }),
    transform: postgres.fromCamel,
  });
  try {
    const store = await openPostgresJsNodeRows(outgoing, {
      documentId: rootId(),
      seedIfMissing: ['one'],
    });
    await store.set([3], true);
    expect(await store.readSnapshot()).toStrictEqual(['one', , , true]);
  } finally {
    await outgoing.end();
  }
});

test('opt-in preparation retains fixed queries on the Postgres.js session', async () => {
  const store = await openPostgresJsNodeRows(sql, {
    documentId: rootId(),
    prepareStatements: true,
    seedIfMissing: { value: true },
  });
  expect(await store.readSnapshot(['value'])).toBe(true);
  expect(await store.readSnapshot(['value'])).toBe(true);
  const prepared = await sql.unsafe(
    "SELECT count(*)::int AS count FROM pg_prepared_statements WHERE statement LIKE 'WITH RECURSIVE path_walk%'",
  );
  expect(prepared[0]?.['count']).toBe(1);
});
