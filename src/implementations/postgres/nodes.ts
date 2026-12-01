import { StoreFormatError } from '../../tree/errors';
import { KvasError } from '../../core/kvas-errors';
import { utf8Length } from '../../json/limits';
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

/** Seeds a missing path in one statement, with parents and children linked by their reserved IDs. */
export async function insertBranchChain(
  client: PostgresQueries,
  rootId: string,
  parent: string,
  branches: readonly { key: JsonKey; kind: JsonBranch }[],
): Promise<NodeRow> {
  const { rows } = await client.query(
    `WITH reserved AS (
      SELECT nextval(pg_get_serial_sequence('kvas.nodes', 'id')) AS id,
        segment, tag, array_length, position
      FROM unnest($3::text[], $4::text[], $5::bigint[]) WITH ORDINALITY
        AS input(segment, tag, array_length, position)
    ), inserted AS (
      INSERT INTO kvas.nodes (id, root_id, parent_id, segment, tag, array_length)
      OVERRIDING SYSTEM VALUE
      SELECT child.id, $1, coalesce(parent.id, $2::bigint),
        child.segment, child.tag, child.array_length
      FROM reserved child LEFT JOIN reserved parent ON parent.position = child.position - 1
      ORDER BY child.position
      RETURNING id, parent_id, segment, tag, array_length
    )
    SELECT inserted.id::text, inserted.parent_id::text, inserted.segment,
      inserted.tag, inserted.array_length::text, NULL::text AS payload,
      (SELECT count(*)::text FROM inserted) AS inserted_count
    FROM reserved JOIN inserted USING (id) WHERE reserved.position = cardinality($3::text[])`,
    [
      rootId,
      parent,
      branches.map(({ key }) => JSON.stringify(key)),
      branches.map(({ kind }) => kind.type),
      branches.map(({ kind }) => (kind.type === 'array' ? kind.length : null)),
    ],
  );
  const deepest = rows[0];
  if (!deepest || Number(deepest['inserted_count']) !== branches.length)
    throw new KvasError('KVAS node insert did not return its ID');
  return deepest as unknown as NodeRow;
}

type InsertParent = {
  id?: string | null;
  position?: number;
  remaining: number;
};

type PendingNode = {
  parent: InsertParent;
  segment: string | null;
  node: JsonNode;
};

type InsertRow = {
  entry: PendingNode;
  payload: string | null;
  children?: InsertParent;
};

const insertRowsPerBatch = 2048;
const insertBytesPerBatch = 1024 * 1024;

async function insertNodeBatch(
  client: PostgresQueries,
  rootId: string,
  batch: readonly InsertRow[],
): Promise<void> {
  const { rows } = await client.query(
    `WITH reserved AS (
      SELECT nextval(pg_get_serial_sequence('kvas.nodes', 'id')) AS id, input.*
      FROM unnest($2::bigint[], $3::bigint[], $4::text[], $5::text[],
        $6::text[], $7::bigint[], $8::text[]) WITH ORDINALITY
        AS input(parent_id, parent_position, segment, tag, payload, array_length, return_id, position)
    ), inserted AS (
      INSERT INTO kvas.nodes (id, root_id, parent_id, segment, tag, payload, array_length)
      OVERRIDING SYSTEM VALUE
      SELECT child.id, $1, coalesce(parent.id, child.parent_id),
        child.segment, child.tag, child.payload, child.array_length
      FROM reserved child LEFT JOIN reserved parent ON parent.position = child.parent_position
      ORDER BY child.position
      RETURNING id
    ), count_inserted AS (
      SELECT count(*)::text AS total FROM inserted
    )
    SELECT count_inserted.total, needed.position, needed.id::text
    FROM count_inserted LEFT JOIN (
      SELECT reserved.position, inserted.id FROM reserved
      JOIN inserted USING (id) WHERE reserved.return_id = '1'
    ) needed ON true`,
    [
      rootId,
      batch.map(({ entry }) => entry.parent.id ?? null),
      batch.map(({ entry }) => entry.parent.position ?? null),
      batch.map(({ entry }) => entry.segment),
      batch.map(({ entry }) =>
        entry.node.kind === 'leaf' ? 'leaf' : entry.node.branchKind.type,
      ),
      batch.map(({ payload }) => payload),
      batch.map(({ entry: { node } }) =>
        node.kind === 'branch' && node.branchKind.type === 'array'
          ? node.branchKind.length
          : null,
      ),
      batch.map(({ children }) => ((children?.remaining ?? 0) > 0 ? '1' : '0')),
    ],
  );
  if (Number(rows[0]?.['total']) !== batch.length)
    throw new KvasError('KVAS node insert did not insert every row');
  for (const row of rows) {
    if (row['position'] === null) continue;
    const parent = batch[Number(row['position']) - 1]?.children;
    if (parent && typeof row['id'] === 'string') parent.id = row['id'];
  }
  for (const { children } of batch) {
    if (!children?.remaining) continue;
    if (children.id === undefined)
      throw new KvasError('KVAS node insert did not return its ID');
    delete children.position;
  }
}

export async function insertSubtree(
  client: PostgresQueries,
  rootId: string,
  parent: string | null,
  key: JsonKey | null,
  node: JsonNode,
): Promise<void> {
  const stack: PendingNode[] = [
    {
      parent: { id: parent, remaining: 1 },
      segment: key === null ? null : JSON.stringify(key),
      node,
    },
  ];

  while (stack.length) {
    const batch: InsertRow[] = [];
    let bytes = 0;
    while (stack.length && batch.length < insertRowsPerBatch) {
      const entry = stack[stack.length - 1]!;
      const current = entry.node;
      const payload =
        current.kind === 'leaf' ? JSON.stringify(current.value) : null;
      // Allow for array parameter escaping and fixed metadata. A single row
      // larger than the target has to be sent alone.
      const size =
        128 + 2 * (utf8Length(entry.segment ?? '') + utf8Length(payload ?? ''));
      if (batch.length && bytes + size > insertBytesPerBatch) break;
      bytes += size;
      stack.pop();
      entry.parent.remaining--;
      const row: InsertRow = { entry, payload };
      batch.push(row);
      if (current.kind === 'branch' && current.entries.length) {
        const children = {
          position: batch.length,
          remaining: current.entries.length,
        };
        row.children = children;
        for (let index = current.entries.length - 1; index >= 0; index--) {
          const [childKey, child] = current.entries[index]!;
          stack.push({
            parent: children,
            segment: JSON.stringify(childKey),
            node: child,
          });
        }
      }
    }
    await insertNodeBatch(client, rootId, batch);
  }
}
