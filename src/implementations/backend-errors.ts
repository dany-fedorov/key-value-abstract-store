import { KvasError } from '../core/kvas-errors';
import { CommitOutcomeUnknownError } from '../tree/errors';

/** A filesystem write reached rename, but its durable outcome could not be confirmed. */
export class FileCommitError extends CommitOutcomeUnknownError {
  constructor(cause: unknown) {
    super(
      cause,
      'The KVAS file update may have committed. Read the store before retrying.',
    );
    this.name = 'FileCommitError';
  }
}

/** Another writer held the file lock beyond the requested timeout. */
export class FileLockTimeoutError extends KvasError {
  constructor(readonly lockPath: string) {
    super(`Timed out acquiring KVAS file lock at ${lockPath}`);
    this.name = 'FileLockTimeoutError';
  }
}

/** Definitive contention after all configured conditional write attempts. */
export class DynamoWriteConflictError extends KvasError {
  constructor() {
    super('KVAS DynamoDB write exceeded its conflict retry limit');
    this.name = 'DynamoWriteConflictError';
  }
}

/** The local queue for a DynamoDB document reached its admission limit. */
export class DynamoWriteQueueFullError extends KvasError {
  constructor(readonly maxQueuedWrites: number) {
    super('The KVAS DynamoDB document write queue is full');
    this.name = 'DynamoWriteQueueFullError';
  }
}

/** An inconclusive DynamoDB write response, including transport errors without response metadata. */
export class DynamoCommitError extends CommitOutcomeUnknownError {
  constructor(cause: unknown) {
    super(
      cause,
      'DynamoDB commit outcome is unknown. Read the store before retrying.',
    );
    this.name = 'DynamoCommitError';
  }
}
