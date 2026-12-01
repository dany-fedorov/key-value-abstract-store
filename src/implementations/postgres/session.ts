import { CommitOutcomeUnknownError } from '../../tree/errors';
import type { PostgresSettings } from './admission';

export interface PostgresClient {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  release(error?: Error | boolean): void;
}

export interface PostgresPool {
  connect(): Promise<PostgresClient>;
}

export type PostgresQueries = Pick<PostgresClient, 'query'>;

/** The subset of a Postgres.js pool that runs a managed transaction. */
export interface PostgresJsSql {
  readonly options: {
    readonly fetch_types: boolean;
    readonly transform: Record<
      'column' | 'value' | 'row',
      { readonly from: unknown }
    >;
    readonly types: Record<
      string,
      { readonly to: number; readonly from: readonly number[] }
    >;
  };
  begin(
    options: string,
    run: (sql: {
      unsafe(
        text: string,
        values?: unknown[],
        options?: { prepare?: boolean },
      ): PromiseLike<Record<string, unknown>[] & { count: number | null }>;
    }) => Promise<void>,
  ): Promise<unknown>;
}

export type PostgresRowDatabase = PostgresPool | PostgresJsSql;

export class PostgresCommitError extends CommitOutcomeUnknownError {
  constructor(cause: unknown) {
    super(
      cause,
      'PostgreSQL commit outcome is unknown. Read the store before retrying.',
    );
    this.name = 'PostgresCommitError';
  }
}

const preparedNames = new Map<string, string>();
let preparedPrefix: string | undefined;

function preparePgQueries(client: PostgresClient): PostgresClient {
  const namedClient = client as unknown as {
    query(config: {
      name: string;
      text: string;
      values: unknown[];
    }): ReturnType<PostgresClient['query']>;
  };
  return {
    release: client.release.bind(client),
    query(text, values) {
      if (!values?.length) return client.query(text, values);
      let name = preparedNames.get(text);
      if (!name) {
        preparedPrefix ??= 'kvas_' + Math.random().toString(36).slice(2);
        name = preparedPrefix + '_' + preparedNames.size;
        preparedNames.set(text, name);
      }
      return namedClient.query({ name, text, values });
    },
  };
}

export async function transaction<T>(
  pool: PostgresPool,
  begin: string,
  run: (client: PostgresClient) => Promise<T>,
  reportUnknownCommit = false,
  settings?: PostgresSettings,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(begin);
    const queries = settings?.prepareStatements
      ? preparePgQueries(client)
      : client;
    await configureTransaction(queries, settings);
    const value = await run(queries);
    try {
      await client.query('COMMIT');
    } catch (error) {
      discard = true;
      throw reportUnknownCommit ? new PostgresCommitError(error) : error;
    }
    return value;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

async function configureTransaction(
  client: PostgresQueries,
  settings?: PostgresSettings,
): Promise<void> {
  if (settings)
    await client.query(
      `SELECT set_config('lock_timeout',
         least($1::integer, nullif(extract(epoch FROM current_setting('lock_timeout')::interval)*1000,0)::bigint)::text, true),
       set_config('statement_timeout',
         least($2::integer, nullif(extract(epoch FROM current_setting('statement_timeout')::interval)*1000,0)::bigint)::text, true)`,
      [String(settings.lockTimeoutMs), String(settings.statementTimeoutMs)],
    );
}

// PostgreSQL OIDs for bool, bigint, int, text, text[], and bigint[] used by node queries.
const nodeRowTypeOids = new Set([16, 20, 23, 25, 1009, 1016]);

function checkPostgresJsOptions({ options }: PostgresJsSql): void {
  const { column, value, row } = options.transform;
  if (column.from || value.from || row.from)
    throw new TypeError(
      'KVAS requires a Postgres.js pool without incoming column, value, or row transforms',
    );
  if (!options.fetch_types)
    throw new TypeError(
      'KVAS requires Postgres.js array type discovery (fetch_types: true)',
    );
  for (const type of Object.values(options.types)) {
    if (
      nodeRowTypeOids.has(type.to) ||
      type.from.some((oid) => nodeRowTypeOids.has(oid))
    )
      throw new TypeError(
        'KVAS requires default Postgres.js codecs for node row column and parameter types',
      );
  }
}

export async function rowTransaction<T>(
  database: PostgresRowDatabase,
  begin: string,
  run: (client: PostgresQueries) => Promise<T>,
  reportUnknownCommit = false,
  settings?: PostgresSettings,
): Promise<T> {
  if ('connect' in database)
    return transaction(database, begin, run, reportUnknownCommit, settings);

  checkPostgresJsOptions(database);
  // Postgres.js owns the connection until its callback commits or rolls back.
  let value!: T;
  let committing = false;
  try {
    await database.begin(begin.slice('BEGIN '.length), async (sql) => {
      const client: PostgresQueries = {
        async query(text, values) {
          const rows = await sql.unsafe(
            text,
            values,
            settings?.prepareStatements && values?.length
              ? { prepare: true }
              : undefined,
          );
          return { rows, rowCount: rows.count };
        },
      };
      await configureTransaction(client, settings);
      value = await run(client);
      committing = true;
    });
  } catch (error) {
    if (committing && reportUnknownCommit) throw new PostgresCommitError(error);
    throw error;
  }
  return value;
}

export const READ_SNAPSHOT = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
export const WRITE_TRANSACTION = 'BEGIN ISOLATION LEVEL READ COMMITTED';

export async function postgresDocumentExists(
  database: PostgresRowDatabase,
  table: 'roots' | 'jsonb_documents',
  rootId: string,
  settings: PostgresSettings,
): Promise<boolean> {
  const result = await rowTransaction(
    database,
    READ_SNAPSHOT,
    (client) =>
      client.query(`SELECT 1 FROM kvas.${table} WHERE root_id = $1`, [rootId]),
    false,
    settings,
  );
  return result.rows.length !== 0;
}
