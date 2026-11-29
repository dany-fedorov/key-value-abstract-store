import { CommitOutcomeUnknownError } from '../tree/errors';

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
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(begin);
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
