import { defineStorageAdapter } from '../../storage-adapter';
import {
  CommitOutcomeUnknownError,
  DocumentMissingError,
} from '../../tree/errors';
import { KvasError } from '../../core/kvas-errors';
import { JsonStoreLimitError, resolveJsonStoreLimits } from '../../json/limits';
import {
  loadSnapshot,
  seedSnapshot,
  syncSnapshotJson,
} from '../whole-tree-as-json-text';
import type {
  SnapshotChange,
  SnapshotFormatOptions,
} from '../whole-tree-as-json-text';
import type { SyncJsonStoreView } from '../../json/store';
import { toJsonOptions } from '../../json/types';
import type { JsonOptions, JsonStoreOptions } from '../../json/types';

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
  options?: JsonOptions & SnapshotFormatOptions,
): SyncJsonStoreView {
  const key = JSON.stringify(rootId);
  const onScalar = options?.onScalar;
  const limits = resolveJsonStoreLimits(options?.limits);
  db.exec(`CREATE TABLE IF NOT EXISTS kvas_json_roots (
    root_id TEXT PRIMARY KEY NOT NULL,
    snapshot TEXT NOT NULL
  )`);
  // SQLite can encode TEXT as UTF-16. This filter is conservative in either
  // encoding, with the snapshot decoder enforcing the exact UTF-8 limit.
  const select = db.prepare(
    `SELECT CASE WHEN length(CAST(snapshot AS BLOB)) <= 2 * CAST(? AS INTEGER)
      THEN snapshot END AS snapshot FROM kvas_json_roots WHERE root_id = ?`,
  );
  const insert = db.prepare(
    'INSERT INTO kvas_json_roots (root_id, snapshot) VALUES (?, ?)',
  );
  const replace = db.prepare(
    'UPDATE kvas_json_roots SET snapshot = ? WHERE root_id = ? AND snapshot = ?',
  );
  const find = (): string | undefined => {
    const row = select.get(String(limits.maxBytes), key) as
      | { snapshot: string | null }
      | undefined;
    if (row?.snapshot === null)
      throw new JsonStoreLimitError('maxBytes', limits.maxBytes);
    return row?.snapshot;
  };
  const read = (): string => {
    const snapshot = find();
    if (snapshot === undefined)
      throw new DocumentMissingError('KVAS SQLite root no longer exists');
    return snapshot;
  };

  const existing =
    find() ??
    writeTransaction(db, () => {
      const appeared = find();
      if (appeared !== undefined) return appeared;
      const seed = seedSnapshot(options);
      if (Number(insert.run(key, seed).changes) !== 1)
        throw new KvasError('KVAS SQLite root creation affected no rows');
      return seed;
    });
  loadSnapshot(existing, onScalar, limits);

  return syncSnapshotJson(
    read,
    <T>(edit: (current: string) => SnapshotChange<T>) => {
      const before = read();
      const { result, snapshot } = edit(before);
      if (snapshot === undefined) return result;
      return writeTransaction(db, () => {
        if (Number(replace.run(snapshot, key, before).changes) === 1)
          return result;
        const current = read();
        if (current === before)
          throw new KvasError('KVAS SQLite write affected no rows');
        const rebased = edit(current);
        if (
          rebased.snapshot !== undefined &&
          Number(replace.run(rebased.snapshot, key, current).changes) !== 1
        )
          throw new KvasError('KVAS SQLite write affected no rows');
        return rebased.result;
      });
    },
    onScalar,
    limits,
    options?.snapshotFormat,
  );
}

export interface SqliteJsonStoreOptions
  extends JsonStoreOptions,
    SnapshotFormatOptions {
  /** Document identifier within the supplied SQLite database. */
  documentId: string;
}

/** Opens or creates a document and provisions its table. The caller owns the connection. */
export function openOrCreateSqliteJsonStore(
  db: SqliteDatabase,
  options: SqliteJsonStoreOptions,
): SyncJsonStoreView {
  return openSqliteJson(
    db,
    options.documentId,
    Object.assign(toJsonOptions(options), {
      snapshotFormat: options.snapshotFormat,
    }),
  );
}

export const sqliteStorageAdapter = defineStorageAdapter({
  backend: 'sqlite',
  client: 'node-sqlite',
  format: 'whole-tree-as-json-text',
  open: (options: SqliteJsonStoreOptions & { database: SqliteDatabase }) =>
    openOrCreateSqliteJsonStore(options.database, options),
});
