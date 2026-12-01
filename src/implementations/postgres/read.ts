import {
  isArrayIndex,
  validateJsonKey,
  validateJsonPath,
} from '../../json/policy';
import {
  checkJsonPath,
  enforceJsonLimit,
  resolveJsonStoreLimits,
  JsonStoreLimitError,
} from '../../json/limits';
import type { ResolvedJsonStoreLimits } from '../../json/limits';
import type { AsyncJsonDriver } from '../../json/store';
import type { JsonKey, JsonNode } from '../../json/types';
import {
  DocumentMissingError,
  StoreFormatError,
  TreePathError,
} from '../../tree/errors';
import { branch, leaf } from '../../tree/types';
import type { Path } from '../../tree/types';
import { branchKind, segmentKey, storedScalar } from './nodes';
import type { NodeRow } from './nodes';
import { READ_SNAPSHOT, rowTransaction } from './session';
import type { PostgresQueries, PostgresRowDatabase } from './session';
import { defaultPostgresSettings } from './admission';
import type { PostgresSettings } from './admission';

// On a UTF-8 database PostgreSQL can obtain a toasted value's size without loading it.
function utf8Size(column: 'n.payload' | 'payload' | 'segment') {
  return `CASE WHEN current_setting('server_encoding') = 'UTF8' THEN octet_length(${column}) ELSE octet_length(convert_to(${column}, 'UTF8')) END`;
}

type Reader = Pick<AsyncJsonDriver, 'inspect' | 'keys' | 'readSubtree'>;

export async function lookupPathRows(
  client: PostgresQueries,
  rootId: string,
  path: Path<JsonKey>,
  limits: ResolvedJsonStoreLimits,
  readValue = false,
) {
  checkJsonPath(path, limits);
  // Return ancestor metadata for precise path errors. Only the selected leaf needs a payload.
  const { rows } = await client.query(
    `WITH RECURSIVE path_walk(id,depth) AS (
    SELECT id,0 FROM kvas.nodes WHERE root_id=$1 AND parent_id IS NULL
    UNION ALL
    SELECT child.id, parent.depth+1 FROM path_walk parent
    JOIN kvas.nodes child ON child.root_id=$1 AND child.parent_id=parent.id
      AND md5(child.segment)=md5(($2::text[])[parent.depth+1]) AND child.segment=($2::text[])[parent.depth+1]
    WHERE parent.depth < cardinality($2::text[])
  )
  SELECT n.id::text, n.parent_id::text, n.tag,n.array_length::text,
    CASE WHEN $3 AND depth=cardinality($2::text[]) AND ${utf8Size(
      'n.payload',
    )} <= $4::bigint THEN n.payload END AS payload,
    CASE WHEN $3 AND depth=cardinality($2::text[]) THEN ${utf8Size(
      'n.payload',
    )} END AS bytes
  FROM path_walk JOIN kvas.nodes n ON n.root_id=$1 AND n.id=path_walk.id ORDER BY depth`,
    [
      rootId,
      path.map((k) =>
        typeof k === 'string' || isArrayIndex(k) ? JSON.stringify(k) : null,
      ),
      readValue,
      limits.maxBytes,
    ],
  );
  if (!rows.length)
    throw new DocumentMissingError('KVAS PostgreSQL root no longer exists');
  return rows as unknown as (NodeRow & { bytes?: number })[];
}

export async function lookup(
  client: PostgresQueries,
  rootId: string,
  path: Path<JsonKey>,
  limits: ResolvedJsonStoreLimits,
  readValue = false,
) {
  const rows = await lookupPathRows(client, rootId, path, limits, readValue);
  for (let i = 0; i < path.length; i++) {
    const row = rows[i];
    if (!row || row.tag === 'leaf') {
      validateJsonPath(path);
      return undefined;
    }
    validateJsonKey(branchKind(row), path[i]!, path.slice(0, i + 1));
  }
  const target = rows[path.length];
  if (!target) return undefined;
  enforceJsonLimit(limits, 'maxBytes', Number(target['bytes']));
  return target;
}

async function subtree(
  client: PostgresQueries,
  rootId: string,
  root: NodeRow,
  depth: number,
  limits: ResolvedJsonStoreLimits,
): Promise<JsonNode> {
  if (root.tag === 'leaf') return leaf(storedScalar(root.payload));
  // Stop the recursive producer after one over-budget node/depth. Compute sizes from
  // metadata before sending any key or payload to the client. Correlated OFFSET 0
  // probes preserve indexed access to a small subtree in a much larger document.
  // bounded IDs already belong to this document. Fetch by the global primary key
  // so stale statistics cannot turn each fetch into a scan of the document index.
  const { rows } = await client.query(
    `WITH RECURSIVE subtree(id,depth) AS (
    SELECT $2::bigint,0
    UNION ALL
    SELECT child.id, parent.depth+1 FROM subtree parent
    CROSS JOIN LATERAL (
      SELECT id FROM kvas.nodes WHERE root_id=$1 AND parent_id=parent.id ORDER BY id OFFSET 0
    ) child WHERE parent.depth <= $3
  ), bounded AS (SELECT id,depth FROM subtree LIMIT $4::bigint + 1),
  sizes AS (
    SELECT count(*) nodes, max(depth) depth, max(coalesce(array_length,0)) array_length,
      sum(coalesce(${utf8Size(
        'payload',
      )},0)::bigint + CASE WHEN depth=0 THEN 0 ELSE coalesce(${utf8Size(
      'segment',
    )},0) END) bytes
    FROM bounded CROSS JOIN LATERAL (
      SELECT payload, segment, array_length FROM kvas.nodes WHERE id=bounded.id OFFSET 0
    ) n
  ), checked AS (
    SELECT CASE WHEN nodes>$4 THEN 'maxNodes' WHEN depth>$3 THEN 'maxDepth' WHEN bytes>$5 THEN 'maxBytes'
      WHEN array_length>$6 THEN 'maxArrayLength' END AS exceeded FROM sizes
  )
  SELECT checked.exceeded,n.id::text,n.parent_id::text, CASE WHEN n.id<>$2 THEN n.segment END AS segment,n.tag,n.payload,n.array_length::text
  FROM checked LEFT JOIN LATERAL (
    SELECT n.* FROM bounded CROSS JOIN LATERAL (
      SELECT id,parent_id,segment,tag,payload,array_length FROM kvas.nodes WHERE id=bounded.id OFFSET 0
    ) n WHERE checked.exceeded IS NULL OFFSET 0
  ) n ON true`,
    [
      rootId,
      root.id,
      limits.maxDepth - depth,
      limits.maxNodes,
      limits.maxBytes,
      limits.maxArrayLength,
    ],
  );
  const exceeded = rows[0]?.['exceeded'] as
    | keyof ResolvedJsonStoreLimits
    | null;
  if (exceeded) throw new JsonStoreLimitError(exceeded, limits[exceeded]);
  const children = new Map<string, NodeRow[]>();
  for (const row of rows as unknown as NodeRow[]) {
    if (row.id === root.id) continue;
    if (row.parent_id === null)
      throw new StoreFormatError('KVAS subtree contains an invalid child');
    const group = children.get(row.parent_id);
    if (group) group.push(row);
    else children.set(row.parent_id, [row]);
  }
  const build = (row: NodeRow): JsonNode => {
    if (row.tag === 'leaf') return leaf(storedScalar(row.payload));
    const kind = branchKind(row);
    return branch(
      kind,
      (children.get(row.id) ?? []).map(
        (child) => [segmentKey(child.segment, kind), build(child)] as const,
      ),
    );
  };
  return build(root);
}

export function postgresReader(
  pool: PostgresRowDatabase,
  rootId: string,
  pageSize = 4096,
  limits = resolveJsonStoreLimits(),
  settings: PostgresSettings = defaultPostgresSettings,
): Reader {
  const read = <T>(fn: (client: PostgresQueries) => Promise<T>) =>
    rowTransaction(pool, READ_SNAPSHOT, fn, false, settings);
  return {
    inspect(path) {
      return read(async (client) => {
        const row = await lookup(client, rootId, path, limits, true);
        if (!row) return { kind: 'missing' };
        if (row.tag === 'leaf') return leaf(storedScalar(row.payload));
        return { kind: 'branch', branchKind: branchKind(row) };
      });
    },
    readSubtree(path) {
      return read(async (client) => {
        const row = await lookup(client, rootId, path, limits, true);
        return row && subtree(client, rootId, row, path.length, limits);
      });
    },
    async *keys(path) {
      // Materialize bounded key pages in one snapshot; release before user code runs.
      const keys = await read(async (client) => {
        const row = await lookup(client, rootId, path, limits);
        if (!row) return [];
        if (row.tag === 'leaf')
          throw new TreePathError(
            path,
            'Cannot enumerate a leaf',
            'not-a-branch',
          );
        const kind = branchKind(row);
        const found: JsonKey[] = [];
        let cursor = '0',
          bytes = 0;
        while (true) {
          const take = Math.min(pageSize, limits.maxNodes - found.length + 1);
          const { rows } = await client.query(
            `SELECT id::text,
            CASE WHEN sum(${utf8Size(
              'segment',
            )}) OVER (ORDER BY id ROWS UNBOUNDED PRECEDING) <= $5 THEN segment END AS segment,
            ${utf8Size('segment')} AS bytes FROM (
              SELECT id,segment FROM kvas.nodes WHERE root_id=$1 AND parent_id=$2 AND id>$3
              ORDER BY nodes.id LIMIT $4
            ) page ORDER BY page.id`,
            [rootId, row.id, cursor, take, limits.maxBytes - bytes],
          );
          enforceJsonLimit(limits, 'maxNodes', found.length + rows.length);
          for (const child of rows) {
            bytes += Number(child['bytes']);
            enforceJsonLimit(limits, 'maxBytes', bytes);
            found.push(segmentKey(child['segment'] as string, kind));
            cursor = child['id'] as string;
          }
          if (rows.length < take) return found;
        }
      });
      yield* keys;
    },
  };
}
