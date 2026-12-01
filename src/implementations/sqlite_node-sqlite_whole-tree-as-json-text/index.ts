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

function installSqliteSnapshotSchema(db: SqliteDatabase): void {
  const ready = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'kvas_json_roots_refresh_revision'",
  );
  if (ready.get()) return;
  writeTransaction(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS kvas_json_roots (
      root_id TEXT PRIMARY KEY NOT NULL,
      snapshot TEXT NOT NULL,
      revision TEXT NOT NULL DEFAULT ''
    )`);
    if (
      !db
        .prepare(
          "SELECT 1 FROM pragma_table_info('kvas_json_roots') WHERE name = 'revision'",
        )
        .get()
    ) {
      db.exec(
        "ALTER TABLE kvas_json_roots ADD COLUMN revision TEXT NOT NULL DEFAULT ''",
      );
    }
    // Keep revisions valid when older clients update only the snapshot column.
    db.exec(`CREATE TRIGGER IF NOT EXISTS kvas_json_roots_refresh_revision
      AFTER UPDATE OF snapshot ON kvas_json_roots
      FOR EACH ROW WHEN NEW.revision = OLD.revision
      BEGIN
        UPDATE kvas_json_roots SET revision = lower(hex(randomblob(16)))
        WHERE root_id = NEW.root_id;
      END`);
  });
}

interface SnapshotRow {
  snapshot: string;
  revision: string;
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
  installSqliteSnapshotSchema(db);
  // SQLite can encode TEXT as UTF-16. This filter is conservative in either
  // encoding, with the snapshot decoder enforcing the exact UTF-8 limit.
  const select = db.prepare(
    `SELECT CASE WHEN length(CAST(snapshot AS BLOB)) <= 2 * CAST(? AS INTEGER)
      THEN snapshot END AS snapshot, revision FROM kvas_json_roots WHERE root_id = ?`,
  );
  const insert = db.prepare(
    'INSERT INTO kvas_json_roots (root_id, snapshot, revision) VALUES (?, ?, lower(hex(randomblob(16))))',
  );
  const updateSql =
    'UPDATE kvas_json_roots SET snapshot = ?, revision = lower(hex(randomblob(16))) WHERE root_id = ? AND revision = ?';
  const replace = db.prepare(updateSql);
  const replaceUnversioned = db.prepare(updateSql + ' AND snapshot = ?');
  function tryReplace(snapshot: string, current: SnapshotRow): boolean {
    const result =
      current.revision === ''
        ? replaceUnversioned.run(
            snapshot,
            key,
            current.revision,
            current.snapshot,
          )
        : replace.run(snapshot, key, current.revision);
    return Number(result.changes) === 1;
  }
  const find = (): SnapshotRow | undefined => {
    const row = select.get(String(limits.maxBytes), key) as
      | { snapshot: string | null; revision: string }
      | undefined;
    if (!row) return undefined;
    if (row.snapshot === null)
      throw new JsonStoreLimitError('maxBytes', limits.maxBytes);
    return { snapshot: row.snapshot, revision: row.revision };
  };
  const read = (): SnapshotRow => {
    const row = find();
    if (!row)
      throw new DocumentMissingError('KVAS SQLite root no longer exists');
    return row;
  };

  const existing =
    find()?.snapshot ??
    writeTransaction(db, () => {
      const appeared = find();
      if (appeared) return appeared.snapshot;
      const seed = seedSnapshot(options);
      if (Number(insert.run(key, seed).changes) !== 1)
        throw new KvasError('KVAS SQLite root creation affected no rows');
      return seed;
    });
  loadSnapshot(existing, onScalar, limits);

  return syncSnapshotJson(
    () => read().snapshot,
    <T>(edit: (current: string) => SnapshotChange<T>) => {
      const before = read();
      const { result, snapshot } = edit(before.snapshot);
      if (snapshot === undefined) return result;
      return writeTransaction(db, () => {
        if (tryReplace(snapshot, before)) return result;
        const current = read();
        if (
          current.revision === before.revision &&
          current.snapshot === before.snapshot
        )
          throw new KvasError('KVAS SQLite write affected no rows');
        const rebased = edit(current.snapshot);
        if (
          rebased.snapshot !== undefined &&
          !tryReplace(rebased.snapshot, current)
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
