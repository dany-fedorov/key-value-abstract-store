import {
  CommitOutcomeUnknownError,
  DocumentMissingError,
} from '../tree/errors';
import { KvasError } from '../core/kvas-errors';
import { loadSnapshot, seedSnapshot, syncSnapshotJson } from '../json/snapshot';
import type { SnapshotChange } from '../json/snapshot';
import type { SyncJsonStoreView } from '../json/store';
import { toJsonOptions } from '../json/types';
import type { JsonOptions, JsonStoreOptions } from '../json/types';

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
  let attemptingCommit = false;
  try {
    const result = operation();
    attemptingCommit = true;
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      const failure = new AggregateError(
        [error, rollbackError],
        'SQLite rollback failed',
      );
      if (attemptingCommit) {
        throw new CommitOutcomeUnknownError(
          failure,
          'SQLite commit outcome is unknown. Read the store before retrying.',
        );
      }
      throw failure;
    }
    throw error;
  }
}

/** @deprecated Use openOrCreateSqliteJsonStore. This factory replaces blocking scalars by default. */
export function openSqliteJson(
  db: SqliteDatabase,
  rootId: string,
  options?: JsonOptions,
): SyncJsonStoreView {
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
    if (!row)
      throw new DocumentMissingError('KVAS SQLite root no longer exists');
    return row.snapshot;
  };

  writeTransaction(db, () => {
    const existing = find();
    if (existing) {
      loadSnapshot(existing.snapshot, onScalar);
    } else if (Number(insert.run(key, seedSnapshot(options)).changes) !== 1) {
      throw new KvasError('KVAS SQLite root creation affected no rows');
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
          throw new KvasError('KVAS SQLite write affected no rows');
        }
        return result;
      }),
    onScalar,
  );
}

export interface SqliteJsonStoreOptions extends JsonStoreOptions {
  /** Document identifier within the supplied SQLite database. */
  documentId: string;
}

/** Opens or creates a document and provisions its table. The caller owns the connection. */
export function openOrCreateSqliteJsonStore(
  db: SqliteDatabase,
  options: SqliteJsonStoreOptions,
): SyncJsonStoreView {
  return openSqliteJson(db, options.documentId, toJsonOptions(options));
}
