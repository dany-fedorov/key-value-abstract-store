import { jsonBudget } from '../../json/limits';
import type { ResolvedJsonStoreLimits } from '../../json/limits';
import { isArrayIndex, MAX_ARRAY_LENGTH } from '../../json/policy';
import type { JsonKey, JsonNode, JsonValue } from '../../json/types';
import { StoreFormatError } from '../../tree/errors';
import { branch, leaf } from '../../tree/types';
import {
  checkPortableSnapshotSize,
  serializeSnapshot,
} from '../whole-tree-as-json-text';

// In Unicode mode a paired surrogate matches its astral code point.
const unsupportedText = /[\u0000\ud800-\udfff]/u;

// Metadata mirrors only branches leading to sparse arrays. Each sparse array
// has its logical length; ancestors use null and only name affected children.
type SparseMetadata = [number | null, { [key: string]: SparseMetadata }];

export type JsonbColumns = readonly [document: string, sparseArrays: string];

export function toJsonbColumns(
  root: JsonNode,
  limits: ResolvedJsonStoreLimits,
): JsonbColumns {
  checkPortableSnapshotSize(root, limits);
  let needsSnapshot = false;
  function body(node: JsonNode): [JsonValue, SparseMetadata | undefined] {
    if (node.kind === 'leaf') {
      if (typeof node.value === 'string' && unsupportedText.test(node.value))
        needsSnapshot = true;
      return [node.value, undefined];
    }
    const kind = node.branchKind;
    const dense = kind.type === 'array' && kind.length === node.entries.length;
    const result = dense
      ? new Array<JsonValue>(kind.length)
      : (Object.create(null) as Record<string, JsonValue>);
    const length = kind.type === 'array' && !dense ? kind.length : null;
    let metadata: SparseMetadata | undefined =
      length === null ? undefined : [length, Object.create(null)];
    for (const [key, child] of node.entries) {
      const field = String(key);
      if (unsupportedText.test(field)) needsSnapshot = true;
      const [value, childMetadata] = body(child);
      (result as Record<string, JsonValue>)[field] = value;
      if (childMetadata) {
        metadata ??= [length, Object.create(null)];
        metadata[1][field] = childMetadata;
      }
    }
    return [result, metadata];
  }
  const [document, metadata] = body(root);
  return needsSnapshot
    ? [JSON.stringify(serializeSnapshot(root, limits)), '[]']
    : [JSON.stringify(document), JSON.stringify(metadata ?? [])];
}

function malformed(): never {
  throw new StoreFormatError(
    'Invalid PostgreSQL JSONB document or sparse array metadata',
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function fromJsonbColumns(
  [document, sparseArrays]: JsonbColumns,
  limits: ResolvedJsonStoreLimits,
): JsonNode | string {
  const root: unknown = JSON.parse(document);
  const metadata: unknown = JSON.parse(sparseArrays);
  const hasMetadata = !(Array.isArray(metadata) && metadata.length === 0);
  if (typeof root === 'string') {
    if (hasMetadata) return malformed();
    // The shared snapshot reader validates the version, size and tree contents.
    return root;
  }
  if (!root || typeof root !== 'object') return malformed();
  const budget = jsonBudget(limits);
  function visit(
    value: unknown,
    shape: unknown,
    depth: number,
    key?: JsonKey,
  ): JsonNode {
    budget.visit(depth, key);
    if (value === null || typeof value !== 'object') {
      if (
        shape !== undefined ||
        !(
          value === null ||
          typeof value === 'string' ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value))
        )
      )
        return malformed();
      budget.scalar(value);
      return leaf(value);
    }
    let length: number | null = Array.isArray(value) ? value.length : null;
    let children: Record<string, unknown> | undefined;
    if (shape !== undefined) {
      if (!Array.isArray(shape) || shape.length !== 2 || !record(shape[1]))
        return malformed();
      const [sparseLength, childShapes] = shape;
      if (sparseLength !== null) {
        if (
          Array.isArray(value) ||
          !Number.isInteger(sparseLength) ||
          sparseLength < 0 ||
          sparseLength > MAX_ARRAY_LENGTH
        )
          return malformed();
        length = sparseLength;
      }
      for (const field of Object.keys(childShapes)) {
        if (!Object.prototype.propertyIsEnumerable.call(value, field))
          return malformed();
      }
      children = childShapes;
    }
    if (length !== null) budget.array(length);
    const entries: [JsonKey, JsonNode][] = [];
    for (const [field, child] of Object.entries(value)) {
      const segment = length === null ? field : Number(field);
      if (
        length !== null &&
        (!isArrayIndex(segment) ||
          segment >= length ||
          String(segment) !== field)
      )
        return malformed();
      const childShape =
        children && Object.prototype.hasOwnProperty.call(children, field)
          ? children[field]
          : undefined;
      entries.push([segment, visit(child, childShape, depth + 1, segment)]);
    }
    return branch(
      length === null ? { type: 'object' } : { type: 'array', length },
      entries,
    );
  }
  const node = visit(root, hasMetadata ? metadata : undefined, 0);
  checkPortableSnapshotSize(node, limits);
  return node;
}
