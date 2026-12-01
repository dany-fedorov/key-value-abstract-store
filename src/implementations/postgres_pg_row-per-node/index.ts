import { defineStorageAdapter } from '../../storage-adapter';
import { withDocumentAdmission, postgresSettings } from '../postgres/admission';
import type {
  PostgresOperationOptions,
  PostgresSettings,
} from '../postgres/admission';
import { resolveJsonStoreLimits } from '../../json/limits';
import type { ResolvedJsonStoreLimits } from '../../json/limits';
import { encodeJson, normalizeJsonNode } from '../../json/codec';
import { asyncJsonView } from '../../json/store';
import type { AsyncJsonStoreView } from '../../json/store';
import { toJsonOptions } from '../../json/types';
import type { JsonOptions, JsonStoreOptions } from '../../json/types';
import { InvalidNodeError } from '../../tree/errors';
import { insertSubtree } from '../postgres/nodes';
import { postgresReader } from '../postgres/read';
import {
  postgresDocumentExists,
  rowTransaction,
  WRITE_TRANSACTION,
} from '../postgres/session';
import type { PostgresPool, PostgresRowDatabase } from '../postgres/session';
import { postgresWriter } from '../postgres/write';

export function encodeRootId(rootId: string): string {
  const encoded = JSON.stringify(rootId);
  if (Buffer.byteLength(encoded, 'utf8') > 1024) {
    throw new RangeError(
      'A PostgreSQL root ID may take at most 1024 bytes when JSON-encoded',
    );
  }
  return encoded;
}

/** @deprecated Use openOrCreatePostgresJsonStore. This factory replaces blocking scalars by default. */
export function openPostgresJson(
  pool: PostgresPool,
  rootId: string,
  options?: JsonOptions & PostgresOperationOptions,
): Promise<AsyncJsonStoreView> {
  return openRows(pool, rootId, options);
}

async function openRows(
  pool: PostgresRowDatabase,
  rootId: string,
  options?: JsonOptions & PostgresOperationOptions,
): Promise<AsyncJsonStoreView> {
  const onScalar = options?.onScalar;
  const storedId = encodeRootId(rootId);
  const limits = resolveJsonStoreLimits(options?.limits);
  const settings = postgresSettings(options);
  if (!(await postgresDocumentExists(pool, 'roots', storedId, settings))) {
    await withDocumentAdmission(pool, storedId, settings, () =>
      ensureRoot(pool, storedId, options, limits, settings),
    );
  }
  return asyncJsonView(
    {
      ...postgresReader(pool, storedId, undefined, limits, settings),
      ...postgresWriter(pool, storedId, onScalar, limits, settings),
    },
    limits,
  );
}

export async function openPostgresReader(
  pool: PostgresPool,
  rootId: string,
  options?: JsonOptions & PostgresOperationOptions,
) {
  const storedId = encodeRootId(rootId);
  const limits = resolveJsonStoreLimits(options?.limits);
  const settings = postgresSettings(options);
  if (!(await postgresDocumentExists(pool, 'roots', storedId, settings))) {
    await withDocumentAdmission(pool, storedId, settings, () =>
      ensureRoot(pool, storedId, options, limits, settings),
    );
  }
  return postgresReader(pool, storedId, undefined, limits, settings);
}

async function ensureRoot(
  pool: PostgresRowDatabase,
  rootId: string,
  options: JsonOptions | undefined,
  limits: ResolvedJsonStoreLimits,
  settings: PostgresSettings,
) {
  await rowTransaction(
    pool,
    WRITE_TRANSACTION,
    async (client) => {
      const { rows } = await client.query(
        'INSERT INTO kvas.roots (root_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING root_id',
        [rootId],
      );
      if (!rows.length) return;
      const provided = options?.initial;
      const initial = normalizeJsonNode(
        encodeJson(provided === undefined ? {} : provided, limits),
        limits,
      );
      if (initial.kind === 'leaf')
        throw new InvalidNodeError('A JSON root must be an object or an array');
      await insertSubtree(client, rootId, null, null, initial);
    },
    true,
    settings,
  );
}

export interface PostgresJsonStoreOptions
  extends JsonStoreOptions,
    PostgresOperationOptions {
  /** Document identifier, up to 1024 bytes after JSON encoding. */
  documentId: string;
}

/** Opens or creates a document. Install the KVAS schema first and close the pool yourself. */
export function openOrCreatePostgresJsonStore(
  pool: PostgresPool,
  options: PostgresJsonStoreOptions,
): Promise<AsyncJsonStoreView> {
  return openNodeRows(pool, options);
}

export async function openNodeRows(
  pool: PostgresRowDatabase,
  options: PostgresJsonStoreOptions,
): Promise<AsyncJsonStoreView> {
  return openRows(
    pool,
    options.documentId,
    Object.assign(toJsonOptions(options), postgresSettings(options)),
  );
}

export const postgresStorageAdapter = defineStorageAdapter({
  backend: 'postgres',
  client: 'pg',
  format: 'row-per-node',
  open: (options: PostgresJsonStoreOptions & { pool: PostgresPool }) =>
    openOrCreatePostgresJsonStore(options.pool, options),
});
