import { loadSnapshot, seedSnapshot, syncSnapshotJson } from '../json/snapshot';
import type { SnapshotChange } from '../json/snapshot';
import type { SyncJsonStore } from '../json/store';
import type { JsonOptions } from '../json/types';

/** The synchronous subset supported by Node's DatabaseSync and better-sqlite3. */
export interface SqliteDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: string[]): unknown;
    run(...parameters: string[]): { changes: number | bigint };
  };
}

function writeTransaction<T>(db: SqliteDatabase, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'SQLite rollback failed',
      );
    }
    throw error;
  }
}

export function openSqliteJson(
  db: SqliteDatabase,
  rootId: string,
  options?: JsonOptions,
): SyncJsonStore {
  const key = JSON.stringify(rootId);
  const onScalar = options?.onScalar;
  db.exec(`CREATE TABLE IF NOT EXISTS kvas_json_roots (
    root_id TEXT PRIMARY KEY NOT NULL,
    snapshot TEXT NOT NULL
  )`);
  const select = db.prepare(
    'SELECT snapshot FROM kvas_json_roots WHERE root_id = ?',
  );
  const insert = db.prepare(
    'INSERT INTO kvas_json_roots (root_id, snapshot) VALUES (?, ?)',
  );
  const replace = db.prepare(
    'UPDATE kvas_json_roots SET snapshot = ? WHERE root_id = ?',
  );
  const find = () => select.get(key) as { snapshot: string } | undefined;
  const read = (): string => {
    const row = find();
    if (!row) throw new Error('KVAS SQLite root no longer exists');
    return row.snapshot;
  };

  writeTransaction(db, () => {
    const existing = find();
    if (existing) {
      loadSnapshot(existing.snapshot, onScalar);
    } else if (Number(insert.run(key, seedSnapshot(options)).changes) !== 1) {
      throw new Error('KVAS SQLite root creation affected no rows');
    }
  });

  return syncSnapshotJson(
    read,
    <T>(edit: (current: string) => SnapshotChange<T>) =>
      writeTransaction(db, () => {
        const { result, snapshot } = edit(read());
        if (
          snapshot !== undefined &&
          Number(replace.run(snapshot, key).changes) !== 1
        ) {
          throw new Error('KVAS SQLite write affected no rows');
        }
        return result;
      }),
    onScalar,
  );
}
