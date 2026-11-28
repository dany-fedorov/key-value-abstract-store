import { encodeJson } from '../json/codec';
import { asyncJsonView } from '../json/store';
import type { AsyncJsonStore } from '../json/store';
import type { JsonOptions } from '../json/types';
import { InvalidNodeError } from '../tree/errors';
import { insertSubtree } from './nodes';
import { postgresReader } from './read';
import { transaction, WRITE_TRANSACTION } from './session';
import type { PostgresPool } from './session';
import { postgresWriter } from './write';

export async function openPostgresJson(
  pool: PostgresPool,
  rootId: string,
  options?: JsonOptions,
): Promise<AsyncJsonStore> {
  const onScalar = options?.onScalar;
  const reader = await openPostgresReader(pool, rootId, options);
  return asyncJsonView({
    ...reader,
    ...postgresWriter(pool, rootId, onScalar),
  });
}

export async function openPostgresReader(
  pool: PostgresPool,
  rootId: string,
  options?: JsonOptions,
) {
  const initial = encodeJson(
    options?.initial === undefined ? {} : options.initial,
  );
  if (initial.kind === 'leaf')
    throw new InvalidNodeError('A JSON root must be an object or an array');
  await transaction(pool, WRITE_TRANSACTION, async (client) => {
    const { rows } = await client.query(
      'INSERT INTO kvas.roots (root_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING root_id',
      [rootId],
    );
    if (rows.length) await insertSubtree(client, rootId, null, null, initial);
  });
  return postgresReader(pool, rootId);
}
