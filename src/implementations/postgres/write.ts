import {
  checkJsonPath,
  checkJsonSubtreePaths,
  enforceJsonLimit,
  resolveJsonStoreLimits,
} from '../../json/limits';
import {
  checkDocumentWriteCapacity,
  withDocumentAdmission,
  defaultPostgresSettings,
} from './admission';
import type { PostgresSettings } from './admission';
import { maximumDecimalKey } from './decimal-keys';
import { normalizeJsonNode } from '../../json/codec';
import { KvasError } from '../../core/kvas-errors';
import {
  allocateJsonKey,
  jsonKindAfterInsert,
  jsonParentKind,
  rejectBlockingScalar,
  validateJsonKey,
} from '../../json/policy';
import type { AsyncJsonDriver } from '../../json/store';
import type { JsonBranch, JsonKey, JsonOptions } from '../../json/types';
import { DocumentMissingError, RootReplacementError } from '../../tree/errors';
import type { Path } from '../../tree/types';
import {
  branchKind,
  childNode,
  insertBranchChain,
  insertSubtree,
} from './nodes';
import type { NodeRow } from './nodes';
import { lookup, lookupPathRows } from './read';
import { rowTransaction, WRITE_TRANSACTION } from './session';
import type { PostgresQueries, PostgresRowDatabase } from './session';

type Writer = Pick<
  AsyncJsonDriver,
  'set' | 'delete' | 'push' | 'checkWriteCapacity'
>;

export function postgresWriter(
  pool: PostgresRowDatabase,
  rootId: string,
  onScalar: JsonOptions['onScalar'],
  limits = resolveJsonStoreLimits(),
  settings: PostgresSettings = defaultPostgresSettings,
): Writer {
  const checkWriteCapacity = () =>
    checkDocumentWriteCapacity(pool, rootId, settings);

  function write<T>(
    operation: (client: PostgresQueries) => Promise<T>,
  ): Promise<T> {
    return withDocumentAdmission(pool, rootId, settings, () =>
      rowTransaction(
        pool,
        WRITE_TRANSACTION,
        async (client) => {
          const lock = await client.query(
            'SELECT root_id FROM kvas.roots WHERE root_id = $1 FOR UPDATE',
            [rootId],
          );
          if (!lock.rows.length)
            throw new DocumentMissingError(
              'KVAS PostgreSQL root no longer exists',
            );
          return operation(client);
        },
        true,
        settings,
      ),
    );
  }

  function remove(client: PostgresQueries, id: string) {
    return client.query(
      'DELETE FROM kvas.nodes WHERE root_id = $1 AND id = $2',
      [rootId, id],
    );
  }

  async function inserted(
    client: PostgresQueries,
    parent: NodeRow,
    key: JsonKey,
  ) {
    const before = branchKind(parent);
    const after = jsonKindAfterInsert(before, key);
    if (after !== before && after.type === 'array') {
      enforceJsonLimit(limits, 'maxArrayLength', after.length);
      await client.query(
        'UPDATE kvas.nodes SET array_length = $3 WHERE root_id = $1 AND id = $2',
        [rootId, parent.id, after.length],
      );
    }
  }

  async function ensureBranch(
    client: PostgresQueries,
    path: Path<JsonKey>,
    nextKey: JsonKey,
  ): Promise<NodeRow> {
    const rows = await lookupPathRows(client, rootId, path, limits);
    let parent = rows[0]!;
    let index = 0;
    for (; index < path.length; index++) {
      const key = path[index]!;
      const prefix = path.slice(0, index + 1);
      validateJsonKey(branchKind(parent), key, prefix);
      const child = rows[index + 1];
      if (!child) break;
      if (child.tag === 'leaf') {
        if (onScalar === 'error') rejectBlockingScalar(prefix);
        await remove(client, child.id);
        break;
      }
      parent = child;
    }
    if (index === path.length) return parent;

    const firstKey = path[index]!;
    const branches: { key: JsonKey; kind: JsonBranch }[] = [];
    for (; index < path.length; index++) {
      const key = path[index]!;
      const createsFinalParent = index + 1 === path.length;
      const followingKey = createsFinalParent ? nextKey : path[index + 1]!;
      const prefix = path.slice(0, index + 1);
      let kind = jsonParentKind(prefix, followingKey);
      if (!createsFinalParent) {
        validateJsonKey(kind, followingKey, path.slice(0, index + 2));
        kind = jsonKindAfterInsert(kind, followingKey);
        if (kind.type === 'array')
          enforceJsonLimit(limits, 'maxArrayLength', kind.length);
      }
      branches.push({ key, kind });
    }
    const deepest = await insertBranchChain(
      client,
      rootId,
      parent.id,
      branches,
    );
    await inserted(client, parent, firstKey);
    return deepest;
  }

  return {
    checkWriteCapacity,
    async set(path, input) {
      if (!path.length) throw new RootReplacementError();
      checkJsonPath(path, limits);
      checkWriteCapacity();
      const node = normalizeJsonNode(input, limits, path.length);
      checkJsonSubtreePaths(node, path, limits);
      await write(async (client) => {
        const key = path[path.length - 1] as JsonKey;
        const parent = await ensureBranch(client, path.slice(0, -1), key);
        validateJsonKey(branchKind(parent), key, path);
        const previous = await childNode(client, rootId, parent.id, key);
        if (previous?.tag === 'leaf' && node.kind === 'leaf') {
          const updated = await client.query(
            'UPDATE kvas.nodes SET payload = $3 WHERE root_id = $1 AND id = $2',
            [rootId, previous.id, JSON.stringify(node.value)],
          );
          if (updated.rowCount !== 1)
            throw new KvasError('KVAS scalar update affected no rows');
        } else {
          if (previous) await remove(client, previous.id);
          await insertSubtree(client, rootId, parent.id, key, node);
        }
        await inserted(client, parent, key);
      });
    },
    async delete(path) {
      checkJsonPath(path, limits);
      if (!path.length) return false;
      return write(async (client) => {
        const previous = await lookup(client, rootId, path, limits);
        if (!previous) return false;
        await remove(client, previous.id);
        return true;
      });
    },
    async push(path, input) {
      checkJsonPath(path, limits);
      checkWriteCapacity();
      const node = normalizeJsonNode(input, limits, path.length + 1);
      return write(async (client) => {
        const parent = await ensureBranch(client, path, 0);
        const kind = branchKind(parent);
        const maximum =
          kind.type === 'object'
            ? await maximumDecimalKey(
                client,
                rootId,
                parent.id,
                limits.maxBytes,
              )
            : undefined;
        const key = allocateJsonKey(
          kind,
          maximum === undefined ? [] : [maximum],
          path,
        );
        checkJsonSubtreePaths(node, [...path, key], limits);
        await insertSubtree(client, rootId, parent.id, key, node);
        await inserted(client, parent, key);
        return key;
      });
    },
  };
}
