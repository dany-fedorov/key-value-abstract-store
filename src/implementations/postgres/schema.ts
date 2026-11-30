import { decimalPredicate, decimalOrder } from './decimal-keys';
import { StoreFormatError } from '../../tree/errors';
import { rowTransaction, WRITE_TRANSACTION } from './session';
import type { PostgresPool, PostgresRowDatabase } from './session';

export function installPostgresSchema(pool: PostgresPool): Promise<void> {
  return installNodeRowsSchema(pool);
}

export async function installNodeRowsSchema(
  pool: PostgresRowDatabase,
): Promise<void> {
  await rowTransaction(pool, WRITE_TRANSACTION, async (client) => {
    await client.query(
      'SELECT pg_advisory_xact_lock(539654417118101503::bigint)',
    );
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS kvas;
      CREATE TABLE IF NOT EXISTS kvas.schema_version (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        version integer NOT NULL
      );
    `);
    const version = (
      await client.query('SELECT version FROM kvas.schema_version')
    ).rows[0];
    if (version) {
      if (version['version'] !== 1) {
        throw new StoreFormatError(
          'Unsupported KVAS PostgreSQL schema version. Use a KVAS release for that schema.',
        );
      }
      const installed = await client.query(
        "SELECT to_regclass('kvas.kvas_decimal_child') IS NOT NULL AS present",
      );
      if (installed.rows[0]?.['present']) return;
    } else {
      await client.query(`
      CREATE TABLE kvas.roots (
        root_id text COLLATE "C" PRIMARY KEY
      );
      CREATE TABLE kvas.nodes (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        root_id text COLLATE "C" NOT NULL REFERENCES kvas.roots ON DELETE CASCADE,
        parent_id bigint,
        segment text COLLATE "C",
        tag text NOT NULL,
        payload text,
        array_length bigint,
        UNIQUE (root_id, id),
        FOREIGN KEY (root_id, parent_id) REFERENCES kvas.nodes (root_id, id) ON DELETE CASCADE,
        CHECK (
          (parent_id IS NULL AND segment IS NULL AND tag IN ('object', 'array'))
          OR (parent_id IS NOT NULL AND segment IS NOT NULL)
        ),
        CHECK (
          (tag = 'object' AND payload IS NULL AND array_length IS NULL)
          OR (tag = 'array' AND payload IS NULL AND array_length IS NOT NULL
              AND array_length BETWEEN 0 AND 4294967295)
          OR (tag = 'leaf' AND payload IS NOT NULL AND array_length IS NULL)
        )
      );
      CREATE UNIQUE INDEX kvas_one_root ON kvas.nodes (root_id) WHERE parent_id IS NULL;
      CREATE INDEX kvas_children ON kvas.nodes (root_id, parent_id, id);
      CREATE INDEX kvas_child_lookup ON kvas.nodes (root_id, parent_id, md5(segment));
      INSERT INTO kvas.schema_version (version) VALUES (1);
    `);
    }
    // Additive index is also installed on existing version-one databases.
    await client.query(`CREATE INDEX IF NOT EXISTS kvas_decimal_child
      ON kvas.nodes (root_id, parent_id, ${decimalOrder}) WHERE ${decimalPredicate}`);
  });
}
