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
  failingLength = path.length,
): void {
  const invalid = typeof key !== 'string' && !isArrayIndex(key);
  const mismatched =
    kind.type === 'object' ? typeof key !== 'string' : !isArrayIndex(key);
  if (invalid || mismatched) {
    throw new TreePathError(
      failingLength === path.length ? path : path.slice(0, failingLength),
      invalid
        ? 'Invalid JSON path segment'
        : 'Path segment does not match the container',
      invalid ? 'invalid-segment' : 'container-mismatch',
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
  let maximum: string | null = null;
  if (kind?.type === 'object') {
    for (const key of keys) maximum = largerCanonicalDecimalKey(maximum, key);
  }
  return nextJsonKey(kind, maximum, path);
}

export function largerCanonicalDecimalKey(
  maximum: string | null,
  candidate: JsonKey,
): string | null {
  if (typeof candidate !== 'string' || !/^(0|[1-9][0-9]*)$/.test(candidate)) {
    return maximum;
  }
  if (
    maximum === null ||
    candidate.length > maximum.length ||
    (candidate.length === maximum.length && candidate > maximum)
  ) {
    return candidate;
  }
  return maximum;
}

export function nextJsonKey(
  kind: JsonBranch | undefined,
  maximum: string | null,
  path: Path<JsonKey>,
): JsonKey {
  if (!kind) return 0;
  if (kind.type === 'array') {
    if (kind.length === MAX_ARRAY_LENGTH)
      throw new TreePathError(path, 'Array length limit reached', 'array-full');
    return kind.length;
  }
  if (maximum === null) return '0';

  let digit = maximum.length - 1;
  while (digit >= 0 && maximum[digit] === '9') digit--;
  if (digit < 0) return '1' + '0'.repeat(maximum.length);
  return (
    maximum.slice(0, digit) +
    String.fromCharCode(maximum.charCodeAt(digit) + 1) +
    '0'.repeat(maximum.length - digit - 1)
  );
}
