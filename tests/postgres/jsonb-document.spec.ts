import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { storageAdapters } from '../../src';
import type { PostgresPool } from '../../src';
import { DocumentMissingError, StoreFormatError } from '../../src/tree/errors';
import {
  installPostgresJsonbSchema,
  openPostgresJsonbDocument,
} from '../../src/implementations/postgres_pg_document-in-jsonb-column';
import { jsonContract } from '../contracts/json';

const connectionString = process.env['KVAS_TEST_DATABASE_URL'];
if (!connectionString) throw new Error('Set KVAS_TEST_DATABASE_URL');
const pool = new Pool({ connectionString });
const peer = new Pool({ connectionString });
const ids: string[] = [];
function newId(suffix = '') {
  const id = randomUUID() + suffix;
  ids.push(JSON.stringify(id));
  return id;
}
beforeAll(() => installPostgresJsonbSchema(pool));
afterEach(async () => {
  await pool.query(
    'DELETE FROM kvas.jsonb_documents WHERE root_id = ANY($1::text[])',
    [ids],
  );
  ids.length = 0;
});
afterAll(() => Promise.all([pool.end(), peer.end()]));

jsonContract('PostgreSQL JSONB document', (options) =>
  openPostgresJsonbDocument(pool, {
    documentId: newId(),
    seedIfMissing: options?.initial,
    whenScalarBlocksWrite: options?.onScalar === 'error' ? 'reject' : 'replace',
  }),
);

test('SQL can query native objects, dense arrays, and present sparse elements', async () => {
  const id = newId();
  const store = await storageAdapters[
    'postgres_pg_document-in-jsonb-column'
  ].open({
    pool,
    documentId: id,
    seedIfMissing: { ordinary: ['😀'] },
  });
  await store.set(['sparse', 1, 'nested', 0], null);
  await store.set(['sparse', 1, 'nested', 2], true);
  const result = await pool.query(
    `SELECT document @> '{"ordinary":["😀"]}' AS ordinary,
       document #> '{sparse,1,nested,2}' AS present FROM kvas.jsonb_documents WHERE root_id = $1`,
    [JSON.stringify(id)],
  );
  expect(result.rows).toEqual([{ ordinary: true, present: true }]);
  await pool.query(
    `UPDATE kvas.jsonb_documents SET document = jsonb_set(document, '{ordinary,0}', '"changed"') WHERE root_id = $1`,
    [JSON.stringify(id)],
  );
  expect(await store.readSnapshot()).toStrictEqual({
    ordinary: ['changed'],
    sparse: [, { nested: [null, , true] }],
  });
});

test('reopens unsupported JSONB text, distinct nulls, and holes without collisions', async () => {
  const id = newId('\u0000\ud800');
  const sparse = new Array<string | null>(3);
  sparse[1] = null;
  sparse[2] = '\udfff';
  const seed = {
    ['__proto__']: 2,
    ['\u0000\ud800']: sparse,
    text: 'a\u0000b',
  };
  const store = await openPostgresJsonbDocument(pool, {
    documentId: id,
    seedIfMissing: seed,
  });
  const reopened = await openPostgresJsonbDocument(peer, {
    documentId: id,
    get seedIfMissing(): never {
      throw new Error('seed getter accessed');
    },
  });
  expect(await reopened.readSnapshot()).toStrictEqual(seed);
  await reopened.delete(['\u0000\ud800']);
  await reopened.delete(['text']);
  expect(await store.readSnapshot()).toStrictEqual({ ['__proto__']: 2 });
  const result = await pool.query(
    "SELECT document -> '__proto__' AS value FROM kvas.jsonb_documents WHERE root_id = $1",
    [JSON.stringify(id)],
  );
  expect(result.rows).toEqual([{ value: 2 }]);
});

test('serializes concurrent allocations from independent pools', async () => {
  const documentId = newId();
  const options = { documentId, seedIfMissing: [] };
  const [left, right] = await Promise.all([
    openPostgresJsonbDocument(pool, options),
    openPostgresJsonbDocument(peer, options),
  ]);
  const values = Array.from({ length: 20 }, (_, index) => index);
  const keys = await Promise.all(
    values.map((i) =>
      (i % 2 ? left : right).insertChildWithGeneratedKey([], i),
    ),
  );
  expect(new Set(keys).size).toBe(20);
  const snapshot = (await left.readSnapshot()) as number[];
  expect(keys.map((key) => snapshot[Number(key)])).toEqual(values);
});

test('rejects invalid external sparse metadata and observes a deleted document', async () => {
  const documentId = newId();
  const store = await openPostgresJsonbDocument(pool, { documentId });
  const args = [JSON.stringify(documentId)];
  await pool.query(
    `UPDATE kvas.jsonb_documents SET sparse_arrays = '[null,{"missing":[4,{}]}]' WHERE root_id = $1`,
    args,
  );
  await expect(store.readSnapshot()).rejects.toBeInstanceOf(StoreFormatError);
  await pool.query('DELETE FROM kvas.jsonb_documents WHERE root_id = $1', args);
  await expect(store.set(['absent'], true)).rejects.toBeInstanceOf(
    DocumentMissingError,
  );
});

test('reports trigger-suppressed allocations and document creation', async () => {
  const documentId = newId();
  const store = await openPostgresJsonbDocument(pool, { documentId });
  // The identifier contains only a fixed prefix and UUID hex digits.
  const name = 'test_suppress_' + documentId.replace(/-/g, '');
  await pool.query(`CREATE FUNCTION kvas.${name}() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
    CREATE TRIGGER ${name} BEFORE INSERT OR UPDATE ON kvas.jsonb_documents FOR EACH ROW
    WHEN (NEW.root_id = '"${documentId}"') EXECUTE FUNCTION kvas.${name}()`);
  try {
    await expect(
      store.insertChildWithGeneratedKey([], 'value'),
    ).rejects.toThrow();
    expect(await store.readSnapshot()).toEqual({});
    await pool.query('DELETE FROM kvas.jsonb_documents WHERE root_id = $1', [
      JSON.stringify(documentId),
    ]);
    await expect(
      openPostgresJsonbDocument(pool, { documentId }),
    ).rejects.toBeInstanceOf(DocumentMissingError);
  } finally {
    await pool.query(
      `DROP TRIGGER ${name} ON kvas.jsonb_documents; DROP FUNCTION kvas.${name}()`,
    );
  }
});

test('rejects an oversized externally written document before transferring its contents', async () => {
  const documentId = newId();
  let largestResult = 0;
  const traced: PostgresPool = {
    async connect() {
      const client = await pool.connect();
      return {
        async query(sql, args) {
          const result = await client.query(sql, args);
          largestResult = Math.max(
            largestResult,
            JSON.stringify(result.rows).length,
          );
          return result;
        },
        release: client.release.bind(client),
      };
    },
  };
  const store = await openPostgresJsonbDocument(traced, {
    documentId,
    limits: { maxBytes: 200 },
  });
  await pool.query(
    `UPDATE kvas.jsonb_documents SET document = jsonb_build_array(repeat('x', 100000)) WHERE root_id = $1`,
    [JSON.stringify(documentId)],
  );
  await expect(store.readSnapshot()).rejects.toMatchObject({
    limit: 'maxBytes',
  });
  expect(largestResult).toBeLessThan(1000);
  await pool.query(
    `UPDATE kvas.jsonb_documents SET document = '{}', sparse_arrays = jsonb_build_array(repeat('x', 100000)) WHERE root_id = $1`,
    [JSON.stringify(documentId)],
  );
  await expect(store.set(['x'], 1)).rejects.toMatchObject({
    limit: 'maxBytes',
  });
  expect(largestResult).toBeLessThan(1000);
});

test('reads PostgreSQL expanded decimals and escaped Unicode fallback under bounded limits', async () => {
  const numbers = new Array<number>(30).fill(Number.MIN_VALUE);
  const store = await openPostgresJsonbDocument(pool, {
    documentId: newId(),
    limits: { maxBytes: 1800 },
    seedIfMissing: numbers,
  });
  expect(await store.readSnapshot()).toEqual(numbers);
  const text = '\u0000' + '\\'.repeat(300);
  await store.set([0], text);
  expect(await store.readSnapshot([0])).toBe(text);
});

test('unchanged JSONB rows skip conversion and external SQL changes invalidate the cache', async () => {
  const documentId = newId();
  const store = await openPostgresJsonbDocument(pool, {
    documentId,
    seedIfMissing: { 'cached-body': 'before' },
  });
  expect(await store.readSnapshot(['cached-body'])).toBe('before');

  const parse = jest.spyOn(JSON, 'parse');
  try {
    expect(await store.readSnapshot(['cached-body'])).toBe('before');
    expect(
      parse.mock.calls.some(([text]) => text.includes('"cached-body"')),
    ).toBe(false);

    await pool.query(
      `UPDATE kvas.jsonb_documents SET document = '{"cached-body":"after"}' WHERE root_id = $1`,
      [JSON.stringify(documentId)],
    );
    expect(await store.readSnapshot(['cached-body'])).toBe('after');
    expect(
      parse.mock.calls.some(([text]) => text.includes('"cached-body"')),
    ).toBe(true);
  } finally {
    parse.mockRestore();
  }
});
