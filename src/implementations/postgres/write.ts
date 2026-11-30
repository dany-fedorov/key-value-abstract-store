import {
  checkJsonPath,
  checkJsonSubtreePaths,
  enforceJsonLimit,
  resolveJsonStoreLimits,
} from '../../json/limits';
import { withDocumentAdmission, defaultPostgresSettings } from './admission';
import type { PostgresSettings } from './admission';
import { maximumDecimalKey } from './decimal-keys';
import { normalizeJsonNode } from '../../json/codec';
import {
  allocateJsonKey,
  jsonKindAfterInsert,
  jsonParentKind,
  rejectBlockingScalar,
  validateJsonKey,
} from '../../json/policy';
import type { AsyncJsonDriver } from '../../json/store';
import type { JsonKey, JsonOptions } from '../../json/types';
import { DocumentMissingError, RootReplacementError } from '../../tree/errors';
import { branch } from '../../tree/types';
import type { Path } from '../../tree/types';
import { branchKind, childNode, insertSubtree, rootNode } from './nodes';
import type { NodeRow } from './nodes';
import { lookup } from './read';
import { rowTransaction, WRITE_TRANSACTION } from './session';
import type { PostgresQueries, PostgresRowDatabase } from './session';

type Writer = Pick<AsyncJsonDriver, 'set' | 'delete' | 'push'>;

export function postgresWriter(
  pool: PostgresRowDatabase,
  rootId: string,
  onScalar: JsonOptions['onScalar'],
  limits = resolveJsonStoreLimits(),
  settings: PostgresSettings = defaultPostgresSettings,
): Writer {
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
    let parent = await rootNode(client, rootId);
    for (const [index, key] of path.entries()) {
      const prefix = path.slice(0, index + 1);
      validateJsonKey(branchKind(parent), key, prefix);
      const child = await childNode(client, rootId, parent.id, key);
      if (child && child.tag !== 'leaf') {
        parent = child;
        continue;
      }
      if (child) {
        if (onScalar === 'error') rejectBlockingScalar(prefix);
        await remove(client, child.id);
      }
      const followingKey =
        index + 1 === path.length ? nextKey : (path[index + 1] as JsonKey);
      const kind = jsonParentKind(prefix, followingKey);
      const id = await insertSubtree(
        client,
        rootId,
        parent.id,
        key,
        branch(kind, []),
      );
      await inserted(client, parent, key);
      parent = {
        id,
        parent_id: parent.id,
        segment: JSON.stringify(key),
        tag: kind.type,
        payload: null,
        array_length: kind.type === 'array' ? String(kind.length) : null,
      };
    }
    return parent;
  }

  return {
    async set(path, input) {
      if (!path.length) throw new RootReplacementError();
      checkJsonPath(path, limits);
      const node = normalizeJsonNode(input, limits, path.length);
      checkJsonSubtreePaths(node, path, limits);
      await write(async (client) => {
        const key = path[path.length - 1] as JsonKey;
        const parent = await ensureBranch(client, path.slice(0, -1), key);
        validateJsonKey(branchKind(parent), key, path);
        const previous = await childNode(client, rootId, parent.id, key);
        if (previous) await remove(client, previous.id);
        await insertSubtree(client, rootId, parent.id, key, node);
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
