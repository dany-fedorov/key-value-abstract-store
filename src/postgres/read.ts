import { validateJsonKey, validateJsonPath } from '../json/policy';
import type { AsyncJsonDriver } from '../json/store';
import type { JsonKey, JsonNode, JsonPrimitive } from '../json/types';
import { StoreFormatError, TreePathError } from '../tree/errors';
import { branch, leaf } from '../tree/types';
import type { Path } from '../tree/types';
import {
  branchKind,
  childNode,
  NODE_COLUMNS,
  rootNode,
  segmentKey,
} from './nodes';
import type { NodeRow } from './nodes';
import { READ_SNAPSHOT, transaction } from './session';
import type { PostgresClient, PostgresPool } from './session';

type Reader = Pick<AsyncJsonDriver, 'inspect' | 'keys' | 'readSubtree'>;

export async function lookup(
  client: PostgresClient,
  rootId: string,
  path: Path<JsonKey>,
) {
  let row: NodeRow | undefined = await rootNode(client, rootId);
  for (const [index, key] of path.entries()) {
    if (!row || row.tag === 'leaf') {
      validateJsonPath(path);
      return undefined;
    }
    validateJsonKey(branchKind(row), key, path.slice(0, index + 1));
    row = await childNode(client, rootId, row.id, key);
  }
  return row;
}

function value(row: NodeRow): JsonPrimitive {
  if (row.payload === null)
    throw new StoreFormatError('KVAS leaf has no payload');
  return JSON.parse(row.payload) as JsonPrimitive;
}

async function subtree(
  client: PostgresClient,
  rootId: string,
  root: NodeRow,
): Promise<JsonNode> {
  if (root.tag === 'leaf') return leaf(value(root));
  const result = await client.query(
    `
    WITH RECURSIVE subtree AS (
      SELECT * FROM kvas.nodes WHERE root_id = $1 AND parent_id = $2
      UNION ALL
      SELECT child.* FROM subtree parent
      JOIN kvas.nodes child ON child.root_id = $1 AND child.parent_id = parent.id
    )
    SELECT ${NODE_COLUMNS} FROM subtree
  `,
    [rootId, root.id],
  );
  const children = new Map<string, NodeRow[]>();
  for (const row of result.rows as unknown as NodeRow[]) {
    if (row.parent_id === null)
      throw new StoreFormatError('KVAS subtree contains an invalid child');
    const group = children.get(row.parent_id);
    if (group) group.push(row);
    else children.set(row.parent_id, [row]);
  }
  function build(row: NodeRow): JsonNode {
    if (row.tag === 'leaf') return leaf(value(row));
    const entries = (children.get(row.id) ?? []).map(
      (child) => [segmentKey(child.segment), build(child)] as const,
    );
    return branch(branchKind(row), entries);
  }
  return build(root);
}

export function postgresReader(
  pool: PostgresPool,
  rootId: string,
  pageSize = 128,
): Reader {
  return {
    inspect(path) {
      return transaction(pool, READ_SNAPSHOT, async (client) => {
        const row = await lookup(client, rootId, path);
        if (!row) return { kind: 'missing' };
        return row.tag === 'leaf'
          ? leaf(value(row))
          : { kind: 'branch', branchKind: branchKind(row) };
      });
    },
    readSubtree(path) {
      return transaction(pool, READ_SNAPSHOT, async (client) => {
        const row = await lookup(client, rootId, path);
        return row && subtree(client, rootId, row);
      });
    },
    async *keys(path) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query(READ_SNAPSHOT);
        const row = await lookup(client, rootId, path);
        if (!row) return;
        if (row.tag === 'leaf')
          throw new TreePathError(
            path,
            'Cannot enumerate a leaf',
            'not-a-branch',
          );
        let cursor = '0';
        while (true) {
          const { rows } = await client.query(
            'SELECT id::text, segment FROM kvas.nodes WHERE root_id = $1 AND parent_id = $2 AND id > $3 ORDER BY nodes.id LIMIT $4',
            [rootId, row.id, cursor, pageSize],
          );
          for (const child of rows) {
            cursor = child['id'] as string;
            yield segmentKey(child['segment'] as string);
          }
          if (rows.length < pageSize) return;
        }
      } finally {
        try {
          await client.query('ROLLBACK');
        } catch {
          discard = true;
        } finally {
          client.release(discard);
        }
      }
    },
  };
}
