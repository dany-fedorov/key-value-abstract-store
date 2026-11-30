import { KvasError } from '../core/kvas-errors';
import type { Path } from './types';

// TS 4.7's ES2022 library types Error.cause as Error. Later libraries use
// unknown, and earlier ES targets omit the property altogether.
type NativeErrorCause = Required<Error & { cause?: unknown }>['cause'];

/** A write may have committed. Reconcile the stored data before retrying. */
export class CommitOutcomeUnknownError extends KvasError {
  readonly cause: NativeErrorCause;
  constructor(
    cause: unknown,
    message = 'Commit outcome is unknown. Read the store before retrying.',
  ) {
    super(message);
    this.cause = cause as NativeErrorCause;
    this.name = 'CommitOutcomeUnknownError';
  }
}

/** The class of a path failure. Custom drivers can leave this unspecified. */
export type TreePathErrorReason =
  | 'invalid-segment'
  | 'container-mismatch'
  | 'blocked-by-scalar'
  | 'blocked-by-leaf'
  | 'not-a-branch'
  | 'array-full'
  | 'key-allocation-unavailable'
  | 'unspecified';

/** A path cannot be used for the requested operation. */
export class TreePathError<K = unknown> extends KvasError {
  /** Root-relative prefix at which the operation failed. */
  readonly failingPath: Path<K>;
  /** @deprecated Use failingPath for the root-relative failing prefix. */
  readonly path: Path<K>;

  constructor(
    path: Path<K>,
    message: string,
    readonly reason: TreePathErrorReason = 'unspecified',
  ) {
    super(message);
    this.name = 'TreePathError';
    this.path = this.failingPath = Object.freeze([...path]);
  }
}

/** @deprecated Catch RootReplacementError to identify an absolute-root replacement. */
export class RootMutationError extends KvasError {
  constructor() {
    super('Cannot replace the tree root');
    this.name = 'RootMutationError';
  }
}

/** An attempt to replace the absolute root of a document or tree. */
export class RootReplacementError extends RootMutationError {
  constructor() {
    super();
    this.name = 'RootReplacementError';
  }
}

/** A value or node cannot be represented by the tree. */
export class InvalidNodeError<K = unknown> extends KvasError {
  /** Path within the supplied value or node, when available. */
  readonly inputPath: Path<K> | undefined;

  constructor(message: string, inputPath?: Path<K>) {
    super(message);
    this.name = 'InvalidNodeError';
    this.inputPath = inputPath && Object.freeze([...inputPath]);
  }
}

/** Stored data has an invalid or unsupported format. */
export class StoreFormatError extends KvasError {
  readonly cause?: NativeErrorCause;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause as NativeErrorCause;
    this.name = 'StoreFormatError';
  }
}

/** The document disappeared from its backing store. */
export class DocumentMissingError extends KvasError {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentMissingError';
  }
}

/** The encoded document exceeds its backend's size limit. */
export class DocumentTooLargeError extends KvasError {
  constructor(message: string, readonly limitBytes: number) {
    super(message);
    this.name = 'DocumentTooLargeError';
  }
}
