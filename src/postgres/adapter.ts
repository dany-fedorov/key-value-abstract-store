import { encodeJson, normalizeJsonNode } from '../json/codec';
import { asyncJsonView } from '../json/store';
import type { AsyncJsonStoreView } from '../json/store';
import { toJsonOptions } from '../json/types';
import type { JsonOptions, JsonStoreOptions } from '../json/types';
import { InvalidNodeError } from '../tree/errors';
import { insertSubtree } from './nodes';
import { postgresReader } from './read';
import { transaction, WRITE_TRANSACTION } from './session';
import type { PostgresPool } from './session';
import { postgresWriter } from './write';

function encodeRootId(rootId: string): string {
  const encoded = JSON.stringify(rootId);
  if (Buffer.byteLength(encoded, 'utf8') > 1024) {
    throw new RangeError(
      'A PostgreSQL root ID may take at most 1024 bytes when JSON-encoded',
    );
  }
  return encoded;
}

/** @deprecated Use openOrCreatePostgresJsonStore. This factory replaces blocking scalars by default. */
export async function openPostgresJson(
  pool: PostgresPool,
  rootId: string,
  options?: JsonOptions,
): Promise<AsyncJsonStoreView> {
  const onScalar = options?.onScalar;
  const storedId = encodeRootId(rootId);
  await ensureRoot(pool, storedId, options);
  return asyncJsonView({
    ...postgresReader(pool, storedId),
    ...postgresWriter(pool, storedId, onScalar),
  });
}

export async function openPostgresReader(
  pool: PostgresPool,
  rootId: string,
  options?: JsonOptions,
) {
  const storedId = encodeRootId(rootId);
  await ensureRoot(pool, storedId, options);
  return postgresReader(pool, storedId);
}

async function ensureRoot(
  pool: PostgresPool,
  rootId: string,
  options?: JsonOptions,
) {
  await transaction(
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
        encodeJson(provided === undefined ? {} : provided),
      );
      if (initial.kind === 'leaf')
        throw new InvalidNodeError('A JSON root must be an object or an array');
      await insertSubtree(client, rootId, null, null, initial);
    },
    true,
  );
}

export interface PostgresJsonStoreOptions extends JsonStoreOptions {
  /** Document identifier, up to 1024 bytes after JSON encoding. */
  documentId: string;
}

/** Opens or creates a document. Install the KVAS schema first and close the pool yourself. */
export async function openOrCreatePostgresJsonStore(
  pool: PostgresPool,
  options: PostgresJsonStoreOptions,
): Promise<AsyncJsonStoreView> {
  return openPostgresJson(pool, options.documentId, toJsonOptions(options));
}
