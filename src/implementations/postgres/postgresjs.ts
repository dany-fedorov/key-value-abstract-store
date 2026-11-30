import { openNodeRows } from './adapter';
import type { PostgresJsonStoreOptions } from './adapter';
import { installNodeRowsSchema } from './schema';
import type { PostgresJsSql } from './session';

export type { PostgresJsSql };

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
