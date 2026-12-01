import { InvalidNodeError } from '../tree/errors';
import { branch, leaf } from '../tree/types';
import { isArrayIndex, MAX_ARRAY_LENGTH } from './policy';
import { enforceJsonLimit, jsonBudget, resolveJsonStoreLimits } from './limits';
import type { ResolvedJsonStoreLimits } from './limits';
import type {
  JsonBranch,
  JsonKey,
  JsonNode,
  JsonPath,
  JsonPrimitive,
  JsonValue,
} from './types';

function scalar(value: unknown, path: JsonPath): JsonPrimitive {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number' && Number.isFinite(value))
    return value === 0 ? 0 : value;
  throw new InvalidNodeError('Expected a JSON scalar', path);
}

function visitChild<T>(
  key: JsonKey,
  value: T,
  path: JsonKey[],
  visit: (current: T, path: JsonKey[]) => JsonNode,
): JsonNode {
  path.push(key);
  try {
    return visit(value, path);
  } finally {
    path.pop();
  }
}

export function encodeJson(
  value: unknown,
  limits: ResolvedJsonStoreLimits = resolveJsonStoreLimits(),
  offset = 0,
): JsonNode {
  const ancestors = new Set<object>();
  const budget = jsonBudget(limits, offset);
  function visit(current: unknown, path: JsonKey[]): JsonNode {
    budget.visit(path.length, path[path.length - 1]);
    if (!current || typeof current !== 'object') {
      const value = scalar(current, path);
      budget.scalar(value);
      return leaf(value);
    }
    if (ancestors.has(current))
      throw new InvalidNodeError('A JSON value cannot contain itself', path);
    ancestors.add(current);
    let result: JsonNode;
    if (Array.isArray(current)) {
      const length = current.length;
      budget.array(length);
      const entries: [JsonKey, JsonNode][] = [];
      for (const key of Object.getOwnPropertyNames(current)) {
        const index = Number(key);
        if (isArrayIndex(index) && String(index) === key)
          entries.push([index, visitChild(index, current[index], path, visit)]);
      }
      result = branch({ type: 'array', length }, entries);
    } else {
      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new InvalidNodeError('Expected a plain JSON object', path);
      }
      const entries: [JsonKey, JsonNode][] = [];
      for (const key in current) {
        if (!Object.prototype.hasOwnProperty.call(current, key)) continue;
        entries.push([
          key,
          visitChild(
            key,
            (current as Record<string, unknown>)[key],
            path,
            visit,
          ),
        ]);
      }
      result = branch({ type: 'object' }, entries);
    }
    ancestors.delete(current);
    return result;
  }
  return visit(value, []);
}

export function decodeJson(node: JsonNode): JsonValue {
  if (node.kind === 'leaf') return node.value;
  if (node.branchKind.type === 'array') {
    const { length } = node.branchKind;
    let array: JsonValue[];
    if (length >= 4096 && node.entries.length * 8 < length) {
      array = [];
      // Establish the logical length through a distant own index to avoid
      // reserving storage for every hole on engines with sparse arrays.
      Object.defineProperty(array, length - 1, {
        value: null,
        configurable: true,
      });
      delete array[length - 1];
    } else {
      array = new Array<JsonValue>(length);
    }
    for (const [key, child] of node.entries)
      array[key as number] = decodeJson(child);
    return array;
  }
  return Object.fromEntries(
    node.entries.map(([key, child]) => [key, decodeJson(child)]),
  );
}

export function normalizeJsonNode(
  node: JsonNode,
  limits: ResolvedJsonStoreLimits = resolveJsonStoreLimits(),
  offset = 0,
): JsonNode {
  const ancestors = new Set<JsonNode>();
  const budget = jsonBudget(limits, offset);
  function visit(current: JsonNode, path: JsonKey[]): JsonNode {
    budget.visit(path.length, path[path.length - 1]);
    if (current?.kind === 'leaf') {
      const value = scalar(current.value, path);
      budget.scalar(value);
      return leaf(value);
    }
    if (current?.kind !== 'branch' || !Array.isArray(current.entries)) {
      throw new InvalidNodeError('Expected a tree branch or leaf', path);
    }
    if (ancestors.has(current))
      throw new InvalidNodeError('A JSON branch cannot contain itself', path);
    const kind = current.branchKind;
    let copy: JsonBranch;
    if (kind?.type === 'object') copy = { type: 'object' };
    else if (
      kind?.type === 'array' &&
      Number.isInteger(kind.length) &&
      kind.length >= 0 &&
      kind.length <= MAX_ARRAY_LENGTH
    ) {
      budget.array(kind.length);
      copy = { type: 'array', length: kind.length === 0 ? 0 : kind.length };
    } else {
      throw new InvalidNodeError('Invalid JSON branch kind', path);
    }
    ancestors.add(current);
    enforceJsonLimit(limits, 'maxNodes', current.entries.length + 1);
    const seen = new Set<JsonKey>();
    const entries = Array.from(current.entries, (entry) => {
      if (!Array.isArray(entry) || entry.length !== 2)
        throw new InvalidNodeError('Invalid branch entry', path);
      const [key, child] = entry;
      if (
        copy.type === 'object'
          ? typeof key !== 'string'
          : !isArrayIndex(key) || key >= copy.length
      ) {
        throw new InvalidNodeError(
          'Branch key does not match its kind or length',
          [...path, key],
        );
      }
      if (seen.has(key))
        throw new InvalidNodeError('Duplicate branch key', [...path, key]);
      seen.add(key);
      return [
        key === 0 ? 0 : key,
        visitChild(key, child, path, visit),
      ] as const;
    });
    ancestors.delete(current);
    return branch(copy, entries);
  }
  return visit(node, []);
}
