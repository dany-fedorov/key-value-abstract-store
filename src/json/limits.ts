import { KvasError } from '../core/kvas-errors';
import type { JsonKey, JsonNode, JsonPath, JsonPrimitive } from './types';

/** Resource limits for one JSON operation. Snapshot adapters also cap stored snapshot bytes. */
export interface JsonStoreLimits {
  /** Maximum root-relative depth. Defaults to 256 and supports up to 1,024. */
  readonly maxDepth?: number | undefined;
  /** Maximum nodes in one input, snapshot read, or key enumeration. Defaults to 100,000. */
  readonly maxNodes?: number | undefined;
  /** Maximum UTF-8 bytes of keys and values. Defaults to 16 MiB. */
  readonly maxBytes?: number | undefined;
  /** Maximum logical length of a JSON array. Defaults to 1,000,000. */
  readonly maxArrayLength?: number | undefined;
}

export type ResolvedJsonStoreLimits = Readonly<
  Record<keyof JsonStoreLimits, number>
>;

const defaults: ResolvedJsonStoreLimits = Object.freeze({
  maxDepth: 256,
  maxNodes: 100000,
  maxBytes: 16 * 1024 * 1024,
  maxArrayLength: 1000000,
});

/** A JSON operation exceeded a configured resource limit. */
export class JsonStoreLimitError extends KvasError {
  constructor(readonly limit: keyof JsonStoreLimits, readonly maximum: number) {
    super(`JSON store operation exceeded ${limit} (${maximum})`);
    this.name = 'JsonStoreLimitError';
  }
}

export function resolveJsonStoreLimits(
  options?: JsonStoreLimits,
): ResolvedJsonStoreLimits {
  if (options === undefined) return defaults;
  const result = { ...defaults };
  for (const key of Object.keys(result) as (keyof JsonStoreLimits)[]) {
    const value = options[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError(`${key} must be a positive safe integer`);
    result[key] = value;
  }
  if (result.maxDepth > 1024)
    throw new RangeError('maxDepth cannot exceed 1024');
  if (result.maxArrayLength > 4294967295)
    throw new RangeError(
      'maxArrayLength exceeds the maximum JSON array length',
    );
  return Object.freeze(result);
}

export function enforceJsonLimit(
  limits: ResolvedJsonStoreLimits,
  limit: keyof JsonStoreLimits,
  current: number,
): void {
  if (current > limits[limit])
    throw new JsonStoreLimitError(limit, limits[limit]);
}

export function utf8Length(value: string): number {
  let bytes = value.length;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) continue;
    if (code <= 0x7ff) {
      bytes++;
      continue;
    }
    bytes += 2;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index++;
    }
  }
  return bytes;
}

/** UTF-8 bytes of a JSON primitive, including JSON escaping and quotes. */
export function jsonPrimitiveBytes(value: JsonPrimitive): number {
  if (typeof value !== 'string') {
    if (typeof value === 'number')
      return Number.isFinite(value) ? String(value).length : 4;
    return value === false ? 5 : 4;
  }

  let bytes = 2;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20) {
      bytes += code >= 8 && code <= 13 && code !== 11 ? 2 : 6;
    } else if (code === 0x22 || code === 0x5c) {
      bytes += 2;
    } else if (code <= 0x7f) {
      bytes++;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code < 0xd800 || code > 0xdfff) {
      bytes += 3;
    } else {
      const next = value.charCodeAt(index + 1);
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else {
        bytes += 6;
      }
    }
  }
  return bytes;
}

export function checkJsonPath(
  path: JsonPath,
  limits: ResolvedJsonStoreLimits,
): number {
  enforceJsonLimit(limits, 'maxDepth', path.length);
  let bytes = 0;
  for (const key of path) bytes = addJsonPathKeyBytes(limits, bytes, key);
  return bytes;
}

function addJsonPathKeyBytes(
  limits: ResolvedJsonStoreLimits,
  bytes: number,
  key: JsonKey,
): number {
  if (typeof key !== 'string') return bytes;
  // A UTF-16 code unit contributes at least one byte in UTF-8.
  enforceJsonLimit(limits, 'maxBytes', bytes + key.length);
  const total = bytes + utf8Length(key);
  enforceJsonLimit(limits, 'maxBytes', total);
  return total;
}

/** Checks addressability of a normalized replacement at its actual destination. */
export function checkJsonSubtreePaths(
  node: JsonNode,
  path: JsonPath,
  limits: ResolvedJsonStoreLimits,
): void {
  function visit(current: JsonNode, bytes: number): void {
    if (current.kind === 'leaf') return;
    for (const [key, child] of current.entries) {
      visit(child, addJsonPathKeyBytes(limits, bytes, key));
    }
  }
  visit(node, checkJsonPath(path, limits));
}

export function jsonBudget(limits: ResolvedJsonStoreLimits, offset = 0) {
  let nodes = 0;
  let bytes = 0;
  function add(value: JsonPrimitive) {
    if (typeof value === 'string')
      enforceJsonLimit(limits, 'maxBytes', bytes + value.length);
    bytes += jsonPrimitiveBytes(value);
    enforceJsonLimit(limits, 'maxBytes', bytes);
  }
  return {
    visit(depth: number, key?: JsonKey) {
      enforceJsonLimit(limits, 'maxDepth', offset + depth);
      enforceJsonLimit(limits, 'maxNodes', ++nodes);
      if (key !== undefined) add(key);
    },
    scalar: add,
    array(length: number) {
      enforceJsonLimit(limits, 'maxArrayLength', length);
    },
  };
}
