import { encodeJson } from '../json/codec';
import type { JsonOptions } from '../json/types';
import { InvalidNodeError } from '../tree/errors';
import { insertSubtree } from './nodes';
import { postgresReader } from './read';
import { transaction, WRITE_TRANSACTION } from './session';
import type { PostgresPool } from './session';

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
