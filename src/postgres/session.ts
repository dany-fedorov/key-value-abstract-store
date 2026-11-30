import { CommitOutcomeUnknownError } from '../tree/errors';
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

export class PostgresCommitError extends CommitOutcomeUnknownError {
  constructor(cause: unknown) {
    super(
      cause,
      'PostgreSQL commit outcome is unknown. Read the store before retrying.',
    );
    this.name = 'PostgresCommitError';
  }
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
    if (settings)
      await client.query(
        `SELECT set_config('lock_timeout',
           least($1::integer, nullif(extract(epoch FROM current_setting('lock_timeout')::interval)*1000,0)::bigint)::text, true),
         set_config('statement_timeout',
           least($2::integer, nullif(extract(epoch FROM current_setting('statement_timeout')::interval)*1000,0)::bigint)::text, true)`,
        [String(settings.lockTimeoutMs), String(settings.statementTimeoutMs)],
      );
    const value = await run(client);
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

export const READ_SNAPSHOT = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
export const WRITE_TRANSACTION = 'BEGIN ISOLATION LEVEL READ COMMITTED';
