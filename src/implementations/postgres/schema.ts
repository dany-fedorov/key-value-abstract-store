import { decimalPattern, decimalPredicate, decimalOrder } from './decimal-keys';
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
    let hasDecimalIndex = false;
    let hasDecimalCache = false;
    if (version) {
      if (version['version'] !== 1) {
        throw new StoreFormatError(
          'Unsupported KVAS PostgreSQL schema version. Use a KVAS release for that schema.',
        );
      }
      const installed = await client.query(
        `SELECT to_regclass('kvas.kvas_decimal_child') IS NOT NULL AS present,
          to_regclass('kvas.long_decimal_maxima') IS NOT NULL AS cached`,
      );
      hasDecimalIndex = installed.rows[0]?.['present'] === true;
      hasDecimalCache = installed.rows[0]?.['cached'] === true;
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
    if (!hasDecimalIndex)
      await client.query(`CREATE INDEX IF NOT EXISTS kvas_decimal_child
        ON kvas.nodes (root_id, parent_id, ${decimalOrder}) WHERE ${decimalPredicate}`);
    if (!hasDecimalCache)
      await client.query(`
        CREATE TABLE kvas.long_decimal_maxima (
          root_id text COLLATE "C" NOT NULL,
          parent_id bigint PRIMARY KEY,
          segment text COLLATE "C" NOT NULL,
          FOREIGN KEY (root_id, parent_id) REFERENCES kvas.nodes (root_id, id) ON DELETE CASCADE
        );

        CREATE FUNCTION kvas.maintain_long_decimal_maximum() RETURNS trigger
        LANGUAGE plpgsql AS $body$
        BEGIN
          IF TG_OP <> 'INSERT' THEN
            DELETE FROM kvas.long_decimal_maxima
            WHERE parent_id = OLD.parent_id AND root_id = OLD.root_id AND segment = OLD.segment;
          END IF;
          IF TG_OP <> 'DELETE' THEN
            UPDATE kvas.long_decimal_maxima SET segment = NEW.segment
            WHERE parent_id = NEW.parent_id AND root_id = NEW.root_id
              AND octet_length(NEW.segment) > 128 AND NEW.segment ~ ${decimalPattern}
              AND (octet_length(NEW.segment), NEW.segment COLLATE "C") >
                  (octet_length(segment), segment);
          END IF;
          RETURN NULL;
        END
        $body$;

        CREATE TRIGGER kvas_remember_long_decimal_insert AFTER INSERT ON kvas.nodes
          FOR EACH ROW WHEN (octet_length(NEW.segment) > 128 AND NEW.segment ~ ${decimalPattern})
          EXECUTE PROCEDURE kvas.maintain_long_decimal_maximum();
        CREATE TRIGGER kvas_remember_long_decimal_delete AFTER DELETE ON kvas.nodes
          FOR EACH ROW WHEN (octet_length(OLD.segment) > 128 AND OLD.segment ~ ${decimalPattern})
          EXECUTE PROCEDURE kvas.maintain_long_decimal_maximum();
        CREATE TRIGGER kvas_remember_long_decimal_move AFTER UPDATE OF segment, parent_id, root_id ON kvas.nodes
          FOR EACH ROW WHEN (
            (OLD.segment, OLD.parent_id, OLD.root_id) IS DISTINCT FROM (NEW.segment, NEW.parent_id, NEW.root_id)
            AND (octet_length(OLD.segment) > 128 OR octet_length(NEW.segment) > 128)
          ) EXECUTE PROCEDURE kvas.maintain_long_decimal_maximum();
      `);
  });
}
