import { defineStorageAdapter } from '../../storage-adapter';
import { KvasError } from '../../core/kvas-errors';
import { JsonStoreLimitError, resolveJsonStoreLimits } from '../../json/limits';
import {
  asyncSnapshotView,
  loadSnapshot,
  seedSnapshotRoot,
} from '../whole-tree-as-json-text';
import type { SnapshotEdit } from '../whole-tree-as-json-text';
import { memoryJsonDriver } from '../memory_js_map-per-branch';
import type { AsyncJsonStoreView } from '../../json/store';
import { toJsonOptions } from '../../json/types';
import { DocumentMissingError } from '../../tree/errors';
import { encodeRootId } from '../postgres_pg_row-per-node';
import type { PostgresJsonStoreOptions } from '../postgres_pg_row-per-node';
import {
  checkDocumentWriteCapacity,
  postgresSettings,
  withDocumentAdmission,
} from '../postgres/admission';
import { fromJsonbColumns, toJsonbColumns } from './codec';
import type { JsonbColumns } from './codec';
import {
  postgresDocumentExists,
  READ_SNAPSHOT,
  transaction,
  WRITE_TRANSACTION,
} from '../postgres/session';
import type { PostgresClient, PostgresPool } from '../postgres/session';

/** Creates the table used by openPostgresJsonbDocument. Safe to run repeatedly. */
export async function installPostgresJsonbSchema(
  pool: PostgresPool,
): Promise<void> {
  await transaction(pool, WRITE_TRANSACTION, async (client) => {
    // Serialize creation of the shared kvas schema with the node-row installer.
    await client.query(
      'SELECT pg_advisory_xact_lock(539654417118101503::bigint)',
    );
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS kvas;
      CREATE TABLE IF NOT EXISTS kvas.jsonb_documents (
        root_id text COLLATE "C" PRIMARY KEY,
        document jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(document) IN ('object','array','string')),
        sparse_arrays jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sparse_arrays) = 'array')
      )
    `);
  });
}

/** Opens one JSONB row. Reads fetch the document and writes replace the row under a lock. */
export async function openPostgresJsonbDocument(
  pool: PostgresPool,
  options: PostgresJsonStoreOptions,
): Promise<AsyncJsonStoreView> {
  const id = encodeRootId(options.documentId);
  const admissionId = 'jsonb:' + id;
  const config = toJsonOptions(options);
  const settings = postgresSettings(options);
  const limits = resolveJsonStoreLimits(config.limits);
  function write<T>(operation: (client: PostgresClient) => Promise<T>) {
    return withDocumentAdmission(pool, admissionId, settings, () =>
      transaction(pool, WRITE_TRANSACTION, operation, true, settings),
    );
  }
  // A PostgreSQL decimal rendered in full can take 326 bytes for a JS double.
  // Its portable snapshot leaf takes at least 27. Delimiters, whitespace and
  // escaping a snapshot as a JSONB string also fit this conservative bound.
  const maxWireBytes = Math.min(2147483647, 16 * limits.maxBytes);
  async function read(
    client: PostgresClient,
    lock: boolean,
  ): Promise<JsonbColumns> {
    // Evaluate the conversion after the row lock returns the current version.
    const result = await client.query(
      `WITH stored AS (
         SELECT document, sparse_arrays FROM kvas.jsonb_documents WHERE root_id = $1${
           lock ? ' FOR UPDATE' : ''
         }
       )
       SELECT
         CASE WHEN octet_length(body.document) <= $2::integer THEN body.document END AS document,
         CASE WHEN octet_length(body.sparse_arrays) <= $2::integer THEN body.sparse_arrays END AS sparse_arrays
       FROM stored
       CROSS JOIN LATERAL (
         SELECT stored.document::text AS document, stored.sparse_arrays::text AS sparse_arrays OFFSET 0
       ) body`,
      [id, maxWireBytes],
    );
    const row = result.rows[0];
    if (!row)
      throw new DocumentMissingError(
        'KVAS PostgreSQL JSONB document no longer exists',
      );
    if (row['document'] === null || row['sparse_arrays'] === null)
      throw new JsonStoreLimitError('maxBytes', limits.maxBytes);
    return [row['document'] as string, row['sparse_arrays'] as string];
  }
  async function save(client: PostgresClient, snapshot: JsonbColumns) {
    const updated = await client.query(
      'UPDATE kvas.jsonb_documents SET document = $2::jsonb, sparse_arrays = $3::jsonb WHERE root_id = $1',
      [id, ...snapshot],
    );
    if (updated.rowCount !== 1)
      throw new KvasError(
        'KVAS PostgreSQL JSONB document update affected no rows',
      );
  }

  if (!(await postgresDocumentExists(pool, 'jsonb_documents', id, settings))) {
    await write(async (client) => {
      const result = await client.query(
        'INSERT INTO kvas.jsonb_documents (root_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING root_id',
        [id],
      );
      if (result.rows.length) {
        await save(
          client,
          toJsonbColumns(seedSnapshotRoot(config.initial, limits), limits),
        );
        return;
      }
      const existing = await client.query(
        'SELECT 1 FROM kvas.jsonb_documents WHERE root_id = $1',
        [id],
      );
      if (!existing.rows.length)
        throw new DocumentMissingError(
          'KVAS PostgreSQL JSONB document was not created',
        );
    });
  }
  return asyncSnapshotView<JsonbColumns>(
    () =>
      transaction(
        pool,
        READ_SNAPSHOT,
        (client) => read(client, false),
        false,
        settings,
      ),
    <T>(edit: SnapshotEdit<T, JsonbColumns>) =>
      write(async (client) => {
        const change = edit(await read(client, true));
        if (change.snapshot !== undefined) await save(client, change.snapshot);
        return change.result;
      }),
    {
      load(columns) {
        const node = fromJsonbColumns(columns, limits);
        return typeof node === 'string'
          ? loadSnapshot(node, config.onScalar, limits)
          : memoryJsonDriver({ onScalar: config.onScalar, limits }, node);
      },
      save: (node) => toJsonbColumns(node, limits),
      matches: (left, right) => left[0] === right[0] && left[1] === right[1],
    },
    limits,
    undefined,
    () => checkDocumentWriteCapacity(pool, admissionId, settings),
  );
}

export const jsonbStorageAdapter = defineStorageAdapter({
  backend: 'postgres',
  client: 'pg',
  format: 'document-in-jsonb-column',
  open: (options: PostgresJsonStoreOptions & { pool: PostgresPool }) =>
    openPostgresJsonbDocument(options.pool, options),
});
