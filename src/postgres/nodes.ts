import { DocumentMissingError, StoreFormatError } from '../tree/errors';
import { KvasError } from '../core/kvas-errors';
import type { JsonBranch, JsonKey, JsonNode } from '../json/types';
import type { PostgresClient } from './session';

export interface NodeRow {
  id: string;
  parent_id: string | null;
  segment: string | null;
  tag: 'object' | 'array' | 'leaf';
  payload: string | null;
  array_length: string | null;
}

export const NODE_COLUMNS =
  'id::text, parent_id::text, segment, tag, payload, array_length::text';

export function branchKind(row: NodeRow): JsonBranch {
  return row.tag === 'array'
    ? { type: 'array', length: Number(row.array_length) }
    : { type: 'object' };
}

export function segmentKey(segment: string | null): JsonKey {
  if (segment === null)
    throw new StoreFormatError('Invalid KVAS child segment');
  return JSON.parse(segment) as JsonKey;
}

export async function rootNode(
  client: PostgresClient,
  rootId: string,
): Promise<NodeRow> {
  const result = await client.query(
    `SELECT ${NODE_COLUMNS} FROM kvas.nodes WHERE root_id = $1 AND parent_id IS NULL`,
    [rootId],
  );
  const row = result.rows[0];
  if (!row)
    throw new DocumentMissingError('KVAS PostgreSQL root no longer exists');
  return row as unknown as NodeRow;
}

export async function childNode(
  client: PostgresClient,
  rootId: string,
  parent: string,
  key: JsonKey,
): Promise<NodeRow | undefined> {
  const result = await client.query(
    `SELECT ${NODE_COLUMNS} FROM kvas.nodes
     WHERE root_id = $1 AND parent_id = $2 AND md5(segment) = md5($3) AND segment = $3`,
    [rootId, parent, JSON.stringify(key)],
  );
  return result.rows[0] as unknown as NodeRow | undefined;
}

export async function insertSubtree(
  client: PostgresClient,
  rootId: string,
  parent: string | null,
  key: JsonKey | null,
  node: JsonNode,
): Promise<string> {
  const tag = node.kind === 'leaf' ? 'leaf' : node.branchKind.type;
  const payload = node.kind === 'leaf' ? JSON.stringify(node.value) : null;
  const length =
    node.kind === 'branch' && node.branchKind.type === 'array'
      ? node.branchKind.length
      : null;
  const { rows } = await client.query(
    'INSERT INTO kvas.nodes (root_id, parent_id, segment, tag, payload, array_length) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text',
    [
      rootId,
      parent,
      key === null ? null : JSON.stringify(key),
      tag,
      payload,
      length,
    ],
  );
  const id = rows[0]?.['id'];
  if (typeof id !== 'string')
    throw new KvasError('KVAS node insert did not return its ID');
  if (node.kind === 'branch') {
    for (const [childKey, child] of node.entries)
      await insertSubtree(client, rootId, id, childKey, child);
  }
  return id;
}
