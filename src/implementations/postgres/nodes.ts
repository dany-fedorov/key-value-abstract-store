import { DocumentMissingError, StoreFormatError } from '../../tree/errors';
import { KvasError } from '../../core/kvas-errors';
import { isArrayIndex } from '../../json/policy';
import type {
  JsonBranch,
  JsonKey,
  JsonNode,
  JsonPrimitive,
} from '../../json/types';
import type { PostgresQueries } from './session';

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

function parseStoredJson(encoded: string | null, field: string): unknown {
  if (typeof encoded !== 'string')
    throw new StoreFormatError(`Invalid KVAS ${field}`);
  try {
    return JSON.parse(encoded);
  } catch (cause) {
    throw new StoreFormatError(`Invalid KVAS ${field}`, cause);
  }
}

export function segmentKey(
  segment: string | null,
  parent: JsonBranch,
): JsonKey {
  const key = parseStoredJson(segment, 'child segment');
  if (parent.type === 'object' && typeof key === 'string') return key;
  if (parent.type === 'array' && isArrayIndex(key) && key < parent.length)
    return key;
  throw new StoreFormatError('KVAS child segment does not match its parent');
}

export function storedScalar(encoded: string | null): JsonPrimitive {
  const value = parseStoredJson(encoded, 'leaf payload');
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  throw new StoreFormatError('KVAS leaf payload is not a JSON scalar');
}

/** Metadata used by write traversal. Reading an old payload is unnecessary for replacement. */
const metadataColumns =
  'id::text, parent_id::text, NULL::text AS segment, tag, NULL::text AS payload, array_length::text';
export async function rootNode(
  client: PostgresQueries,
  rootId: string,
): Promise<NodeRow> {
  const result = await client.query(
    `SELECT ${metadataColumns} FROM kvas.nodes WHERE root_id = $1 AND parent_id IS NULL`,
    [rootId],
  );
  const row = result.rows[0];
  if (!row)
    throw new DocumentMissingError('KVAS PostgreSQL root no longer exists');
  return row as unknown as NodeRow;
}

export async function childNode(
  client: PostgresQueries,
  rootId: string,
  parent: string,
  key: JsonKey,
): Promise<NodeRow | undefined> {
  const result = await client.query(
    `SELECT ${metadataColumns} FROM kvas.nodes
     WHERE root_id = $1 AND parent_id = $2 AND md5(segment) = md5($3) AND segment = $3`,
    [rootId, parent, JSON.stringify(key)],
  );
  return result.rows[0] as unknown as NodeRow | undefined;
}

export async function insertSubtree(
  client: PostgresQueries,
  rootId: string,
  parent: string | null,
  key: JsonKey | null,
  node: JsonNode,
): Promise<string> {
  type Pending = {
    parent: string | null;
    segment: string | null;
    node: JsonNode;
  };
  let level: Pending[] = [
    { parent, segment: key === null ? null : JSON.stringify(key), node },
  ];
  let rootNodeId: string | undefined;
  while (level.length) {
    const next: Pending[] = [];
    for (let offset = 0; offset < level.length; offset += 256) {
      const batch = level.slice(offset, offset + 256);
      const { rows } = await client.query(
        `INSERT INTO kvas.nodes (root_id,parent_id,segment,tag,payload,array_length)
         SELECT $1, * FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[], $6::bigint[])
         RETURNING id::text, parent_id::text, segment`,
        [
          rootId,
          batch.map((x) => x.parent),
          batch.map((x) => x.segment),
          batch.map(({ node: n }) =>
            n.kind === 'leaf' ? 'leaf' : n.branchKind.type,
          ),
          batch.map(({ node: n }) =>
            n.kind === 'leaf' ? JSON.stringify(n.value) : null,
          ),
          batch.map(({ node: n }) =>
            n.kind === 'branch' && n.branchKind.type === 'array'
              ? n.branchKind.length
              : null,
          ),
        ],
      );
      // RETURNING does not promise the same ordering as the input.
      const ids = new Map(
        rows.map((r) => [
          JSON.stringify([r['parent_id'], r['segment']]),
          r['id'],
        ]),
      );
      for (const entry of batch) {
        const id = ids.get(JSON.stringify([entry.parent, entry.segment]));
        if (typeof id !== 'string')
          throw new KvasError('KVAS node insert did not return its ID');
        rootNodeId ??= id;
        if (entry.node.kind === 'branch') {
          for (const [childKey, child] of entry.node.entries)
            next.push({
              parent: id,
              segment: JSON.stringify(childKey),
              node: child,
            });
        }
      }
    }
    level = next;
  }
  return rootNodeId!;
}
