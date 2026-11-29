import { TreePathError } from '../tree/errors';
import type { Path } from '../tree/types';
import type { JsonBranch, JsonKey } from './types';

export const MAX_ARRAY_LENGTH = 4294967295;

export function isArrayIndex(key: unknown): key is number {
  return (
    typeof key === 'number' &&
    Number.isInteger(key) &&
    key >= 0 &&
    key < MAX_ARRAY_LENGTH
  );
}

export function validateJsonPath(path: Path<JsonKey>): void {
  for (let index = 0; index < path.length; index++) {
    const key = path[index];
    if (typeof key !== 'string' && !isArrayIndex(key)) {
      throw new TreePathError(
        path.slice(0, index + 1),
        'Invalid JSON path segment',
        'invalid-segment',
      );
    }
  }
}

export function validateJsonKey(
  kind: JsonBranch,
  key: JsonKey,
  path: Path<JsonKey>,
): void {
  if (typeof key !== 'string' && !isArrayIndex(key)) {
    throw new TreePathError(
      path,
      'Invalid JSON path segment',
      'invalid-segment',
    );
  }
  if (kind.type === 'object' ? typeof key !== 'string' : !isArrayIndex(key)) {
    throw new TreePathError(
      path,
      'Path segment does not match the container',
      'container-mismatch',
    );
  }
}

export function jsonParentKind(_path: Path<JsonKey>, key: JsonKey): JsonBranch {
  return typeof key === 'number'
    ? { type: 'array', length: 0 }
    : { type: 'object' };
}

export function jsonKindAfterInsert(
  kind: JsonBranch,
  key: JsonKey,
): JsonBranch {
  if (kind.type === 'array' && typeof key === 'number' && key >= kind.length) {
    return { type: 'array', length: key + 1 };
  }
  return kind;
}

export function rejectBlockingScalar(path: Path<JsonKey>): never {
  throw new TreePathError(
    path,
    'A scalar blocks the requested write',
    'blocked-by-scalar',
  );
}

export function allocateJsonKey(
  kind: JsonBranch | undefined,
  keys: Iterable<JsonKey>,
  path: Path<JsonKey>,
): JsonKey {
  if (!kind) return 0;
  if (kind.type === 'array') {
    if (kind.length === MAX_ARRAY_LENGTH)
      throw new TreePathError(path, 'Array length limit reached', 'array-full');
    return kind.length;
  }
  let maximum = BigInt(-1);
  for (const key of keys) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) {
      const candidate = BigInt(key);
      if (candidate > maximum) maximum = candidate;
    }
  }
  return (maximum + BigInt(1)).toString();
}
