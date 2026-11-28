import { KvasError } from '../core/kvas-errors';
import type { Path } from './types';

export class TreePathError<K = unknown> extends KvasError {
  readonly path: Path<K>;

  constructor(path: Path<K>, message: string) {
    super(message);
    this.name = 'TreePathError';
    this.path = [...path];
  }
}

export class RootMutationError extends KvasError {
  constructor() {
    super('Cannot replace the tree root');
    this.name = 'RootMutationError';
  }
}

export class InvalidNodeError extends KvasError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidNodeError';
  }
}
