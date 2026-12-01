import type { ResolvedJsonStoreLimits } from '../../json/limits';
import type { JsonNode } from '../../json/types';
import { StoreFormatError } from '../../tree/errors';
import {
  decodeDocumentTree,
  encodeDocumentTree,
} from '../portable-document-tree';
import {
  checkPortableSnapshotSize,
  serializeSnapshot,
} from '../whole-tree-as-json-text';

// In Unicode mode a paired surrogate matches its astral code point.
const unsupportedText = /[\u0000\ud800-\udfff]/u;

// Metadata mirrors only branches leading to sparse arrays. Each sparse array
// has its logical length; ancestors use null and only name affected children.
export type JsonbColumns = readonly [document: string, sparseArrays: string];

export function toJsonbColumns(
  root: JsonNode,
  limits: ResolvedJsonStoreLimits,
): JsonbColumns {
  checkPortableSnapshotSize(root, limits);
  const { document, metadata, unsupported } = encodeDocumentTree(
    root,
    (value) => unsupportedText.test(value),
  );
  return unsupported
    ? [JSON.stringify(serializeSnapshot(root, limits)), '[]']
    : [JSON.stringify(document), JSON.stringify(metadata)];
}

export function fromJsonbColumns(
  [document, sparseArrays]: JsonbColumns,
  limits: ResolvedJsonStoreLimits,
): JsonNode | string {
  const root: unknown = JSON.parse(document);
  const metadata: unknown = JSON.parse(sparseArrays);
  if (typeof root === 'string') {
    if (!Array.isArray(metadata) || metadata.length)
      throw new StoreFormatError(
        'Invalid PostgreSQL JSONB document or sparse array metadata',
      );
    return root;
  }
  const node = decodeDocumentTree(root, metadata, limits);
  checkPortableSnapshotSize(node, limits);
  return node;
}
