import { defineStorageAdapter } from '../../storage-adapter';
import { openNodeRows } from '../postgres_pg_row-per-node';
import type { PostgresJsonStoreOptions } from '../postgres_pg_row-per-node';
import { installNodeRowsSchema } from '../postgres/schema';
import type { PostgresJsSql } from '../postgres/session';

/** Installs the same KVAS node tables used by the pg adapter. */
export function installPostgresJsSchema(sql: PostgresJsSql): Promise<void> {
  return installNodeRowsSchema(sql);
}

/** Opens or creates a node-row document using a caller-owned Postgres.js pool.
 * Use the driver's default result column names, scalar parsers, and array serializers.
 */
export function openPostgresJsNodeRows(
  sql: PostgresJsSql,
  options: PostgresJsonStoreOptions,
) {
  return openNodeRows(sql, options);
}

export const postgresjsStorageAdapter = defineStorageAdapter({
  backend: 'postgres',
  client: 'postgresjs',
  format: 'row-per-node',
  open: (options: PostgresJsonStoreOptions & { sql: PostgresJsSql }) =>
    openPostgresJsNodeRows(options.sql, options),
});
