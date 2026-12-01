import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asAsyncJsonStore,
  createJsonSnapshot,
  storageAdapters,
  CommitOutcomeUnknownError,
  openOrCreateSqliteJsonStore,
  openSqliteJson,
} from '../../src';
import type { SqliteDatabase } from '../../src';
import { jsonContract } from '../contracts/json';

type Database = SqliteDatabase & { close(): void };
const runtime = process as NodeJS.Process & {
  getBuiltinModule(
    id: string,
  ): { DatabaseSync: new (path: string) => Database } | undefined;
};
const sqlite = runtime.getBuiltinModule?.('node:sqlite');
if (!sqlite)
  throw new Error('Run SQLite integration tests with Node 24 or newer');
const { DatabaseSync } = sqlite;
const databases: Database[] = [];
const directory = mkdtempSync(join(tmpdir(), 'kvas-sqlite-'));

function connect(path = ':memory:') {
  const db = new DatabaseSync(path);
  databases.push(db);
  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

jsonContract('SQLite', (options) => openSqliteJson(connect(), 'test', options));

test('named SQLite factories select the requested document and reject blocking scalars by default', async () => {
  const db = connect();
  const store = openOrCreateSqliteJsonStore(db, {
    documentId: 'settings',
    seedIfMissing: { theme: 'dark' },
  });
  const other = openOrCreateSqliteJsonStore(db, { documentId: 'other' });
  const asyncView = asAsyncJsonStore(store);
  await expect(asyncView.set(['theme', 'shade'], 'blue')).rejects.toMatchObject(
    { reason: 'blocked-by-scalar' },
  );
  expect(await asyncView.readSnapshot()).toEqual({ theme: 'dark' });
  expect(other.readSnapshot()).toEqual({});
});

test('two independent connections observe committed changes and keep other roots isolated', () => {
  const filename = join(directory, 'shared.db');
  const first = openSqliteJson(connect(filename), '\0\uD800');
  const second = openSqliteJson(connect(filename), '\0\uD800', {
    initial: { ignored: 1 },
  });
  const other = openSqliteJson(connect(filename), '\0\uFFFD');
  first.set(['array', 3], null);
  second.delete(['array', 3]);
  expect(first.push(['array'], 'append')).toBe(4);
  expect(second.get(['array'])).toStrictEqual([, , , , 'append']);
  expect(other.get([])).toEqual({});
});

test('a busy writer and an aborted SQLite statement preserve prior state', () => {
  const filename = join(directory, 'rollback.db');
  const connection = connect(filename);
  const held = connect(filename);
  const store = openSqliteJson(connection, 'root', { initial: { keep: 1 } });

  held.exec('BEGIN IMMEDIATE');
  try {
    expect(() => store.set(['busy'], 2)).toThrow(/locked|busy/i);
  } finally {
    held.exec('ROLLBACK');
  }

  connection.exec(`CREATE TRIGGER fail_snapshot BEFORE UPDATE ON kvas_json_roots
    BEGIN SELECT RAISE(ABORT, 'write aborted'); END`);
  expect(() => store.set(['failed', 'child'], 3)).toThrow('write aborted');
  expect(store.get([])).toEqual({ keep: 1 });
  connection.exec('DROP TRIGGER fail_snapshot');
  expect(store.push(['queue'], 'ok')).toBe(0);
});

test('an ignored update does not report an allocated key and corrupt rows fail at open', () => {
  const db = connect();
  const store = openSqliteJson(db, 'root');
  db.exec(`CREATE TRIGGER ignore_snapshot BEFORE UPDATE ON kvas_json_roots
    BEGIN SELECT RAISE(IGNORE); END`);
  expect(() => store.push(['queue'], 'ignored')).toThrow('affected no rows');
  expect(store.get([])).toEqual({});
  db.exec(
    "DROP TRIGGER ignore_snapshot; UPDATE kvas_json_roots SET snapshot = 'broken'",
  );
  expect(() => openSqliteJson(db, 'root')).toThrow(/snapshot/i);
});

test('an uncertain SQLite commit uses the portable error and does not replay the write', () => {
  const db = connect();
  let failAfterCommit = false;
  const wrapper: SqliteDatabase = {
    prepare: (sql) => db.prepare(sql),
    exec(sql) {
      db.exec(sql);
      if (sql === 'COMMIT' && failAfterCommit) throw new Error('response lost');
    },
  };
  const store = openOrCreateSqliteJsonStore(wrapper, {
    documentId: 'settings',
  });
  failAfterCommit = true;
  expect(() => store.insertChildWithGeneratedKey(['items'], 1)).toThrow(
    CommitOutcomeUnknownError,
  );
  expect(store.readSnapshot(['items'])).toEqual([1]);
});

test('write preparation starts before the writer lock and rebases if the document changed', () => {
  const filename = join(directory, 'optimistic-edit.db');
  const db = connect(filename);
  const concurrent = openSqliteJson(connect(filename), 'root');
  let observe = false;
  let locked = false;
  const readsWhileLocked: boolean[] = [];
  const connection: SqliteDatabase = {
    exec(sql) {
      if (observe && sql === 'BEGIN IMMEDIATE') {
        concurrent.set(['concurrent'], 1);
        locked = true;
      }
      db.exec(sql);
    },
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        get(...params) {
          if (observe) readsWhileLocked.push(locked);
          return statement.get(...params);
        },
        run: (...params) => statement.run(...params),
      };
    },
  };
  const store = openSqliteJson(connection, 'root');
  observe = true;
  store.set(['local'], 2);
  expect(readsWhileLocked[0]).toBe(false);
  expect(concurrent.get([])).toEqual({ concurrent: 1, local: 2 });
});

test('snapshot byte limits use UTF-8 even in a UTF-16 SQLite database', () => {
  const db = connect();
  db.exec("PRAGMA encoding = 'UTF-16le'");
  const store = openOrCreateSqliteJsonStore(db, {
    documentId: 'unicode',
    limits: { maxBytes: 128 },
  });
  store.set(['x'], '🦊');
  expect(store.readSnapshot(['x'])).toBe('🦊');
});

test.each(['v1', 'compact-v2'] as const)(
  'SQLite can reopen a %s snapshot written by the file adapter',
  async (snapshotFormat) => {
    const filePath = join(directory, snapshotFormat + '-transfer.json');
    const file = await storageAdapters[
      'file_node-fs_whole-tree-as-json-text'
    ].open({ filePath, snapshotFormat });
    await file.set(['items', 3], null);
    const database = connect();
    const options = { database, documentId: 'import' };
    const sqlite =
      storageAdapters['sqlite_node-sqlite_whole-tree-as-json-text'];
    sqlite.open(options);
    database
      .prepare('UPDATE kvas_json_roots SET snapshot = ? WHERE root_id = ?')
      .run(await readFile(filePath, 'utf8'), JSON.stringify('import'));
    const imported = sqlite.open(options);
    expect(imported.readSnapshot(['items'])).toStrictEqual([, , , null]);
    expect(imported.insertChildWithGeneratedKey(['items'], 'next')).toBe(4);
    const persisted = database
      .prepare('SELECT snapshot FROM kvas_json_roots')
      .get() as { snapshot: string };
    expect(JSON.parse(persisted.snapshot)[0]).toBe(
      snapshotFormat === 'compact-v2' ? 2 : 1,
    );
  },
);

test('SQLite migrates old rows and versioned writes bind no previous snapshot text', () => {
  const db = connect();
  const root = '"legacy"';
  db.exec(
    'CREATE TABLE kvas_json_roots (root_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)',
  );
  db.prepare('INSERT INTO kvas_json_roots VALUES (?, ?)').run(
    root,
    createJsonSnapshot({
      seedIfMissing: { retained: true },
    }),
  );
  const writes: string[][] = [];
  const connection: SqliteDatabase = {
    exec: (sql) => db.exec(sql),
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        get: (...params) => statement.get(...params),
        run(...params) {
          if (sql.startsWith('UPDATE kvas_json_roots')) writes.push(params);
          return statement.run(...params);
        },
      };
    },
  };
  const store = openOrCreateSqliteJsonStore(connection, {
    documentId: 'legacy',
  });
  store.set(['first'], 1);
  writes.length = 0;
  store.set(['second'], 2);
  expect(writes).toHaveLength(1);
  expect(writes[0]?.filter((param) => param.startsWith('[1,'))).toHaveLength(1);
  expect(store.readSnapshot()).toEqual({ retained: true, first: 1, second: 2 });
  const revision = db.prepare(
    'SELECT revision FROM kvas_json_roots WHERE root_id = ?',
  );
  const before = revision.get(root);
  db.prepare('UPDATE kvas_json_roots SET snapshot = ? WHERE root_id = ?').run(
    createJsonSnapshot({ seedIfMissing: { legacyWrite: true } }),
    root,
  );
  expect(revision.get(root)).not.toEqual(before);
  expect(store.readSnapshot()).toEqual({ legacyWrite: true });
});
