import { defineStorageAdapter } from '../../storage-adapter';
import {
  DynamoWriteConflictError,
  DynamoWriteQueueFullError,
  DynamoCommitError,
} from '../backend-errors';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { jsonPrimitiveBytes, resolveJsonStoreLimits } from '../../json/limits';
import {
  asyncSnapshotJson,
  loadSnapshot,
  seedSnapshot,
} from '../whole-tree-as-json-text';
import type {
  SnapshotChange,
  SnapshotFormatOptions,
} from '../whole-tree-as-json-text';
import type { AsyncJsonStoreView } from '../../json/store';
import { toJsonOptions } from '../../json/types';
import type { JsonOptions, JsonStoreOptions } from '../../json/types';
import {
  DocumentMissingError,
  DocumentTooLargeError,
  StoreFormatError,
} from '../../tree/errors';

type StringAttributes = Record<string, { S: string }>;

export interface DynamoJsonClient {
  getItem(input: {
    TableName: string;
    Key: StringAttributes;
    ConsistentRead: true;
  }): Promise<{ Item?: Record<string, unknown> | undefined }>;
  putItem(input: {
    TableName: string;
    Item: StringAttributes;
    ConditionExpression: string;
    ExpressionAttributeNames: Record<string, string>;
    ExpressionAttributeValues?: StringAttributes;
    ReturnValuesOnConditionCheckFailure?: 'ALL_OLD';
  }): Promise<unknown>;
}

/** @deprecated Use DynamoDbJsonStoreOptions with openOrCreateDynamoDbJsonStore. */
export interface DynamoJsonOptions extends JsonOptions, SnapshotFormatOptions {
  /** Maximum conditional-write attempts per operation, including the first. */
  maxWriteAttempts?: number | undefined;
  /** Maximum waiting writes for one client and document. */
  maxQueuedWrites?: number | undefined;
}

class LegacyDocumentLimitError extends RangeError {}

type DocumentImage = { version: string; snapshot: string };

interface WriteQueue {
  tail: Promise<void>;
  pending: number;
  image?: DocumentImage;
}

const writeQueues = new WeakMap<DynamoJsonClient, Map<string, WriteQueue>>();
const MAX_ITEM_BYTES = 400 * 1024;

function checkQueueCapacity(
  queue: WriteQueue | undefined,
  maxQueuedWrites: number,
) {
  if (queue && queue.pending > maxQueuedWrites)
    throw new DynamoWriteQueueFullError(maxQueuedWrites);
}

async function withWriteTurn<T>(
  client: DynamoJsonClient,
  id: string,
  maxQueuedWrites: number,
  operation: (queue: WriteQueue) => Promise<T>,
): Promise<T> {
  let queues = writeQueues.get(client);
  if (!queues) writeQueues.set(client, (queues = new Map()));
  const queue: WriteQueue = queues.get(id) ?? {
    tail: Promise.resolve(),
    pending: 0,
  };
  checkQueueCapacity(queue, maxQueuedWrites);
  queues.set(id, queue);
  queue.pending++;
  const previous = queue.tail;
  let release!: () => void;
  queue.tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await previous;
    return await operation(queue);
  } finally {
    if (--queue.pending === 0) queues.delete(id);
    release();
  }
}

interface ServiceError {
  name?: string;
  $metadata?: { attempts?: number; httpStatusCode?: number };
  Item?: Record<string, unknown>;
}

function isConflict(error: unknown): boolean {
  return (
    (error as ServiceError | undefined)?.name ===
    'ConditionalCheckFailedException'
  );
}

function isUnknownWriteOutcome(error: unknown): boolean {
  if (
    error instanceof DocumentTooLargeError ||
    error instanceof LegacyDocumentLimitError
  )
    return false;
  const metadata = (error as ServiceError | undefined)?.$metadata;
  return (
    (metadata?.attempts ?? 1) > 1 ||
    (!isConflict(error) &&
      (metadata?.httpStatusCode === undefined ||
        metadata.httpStatusCode >= 500))
  );
}

function textAttribute(attribute: unknown): string | undefined {
  if (!attribute || typeof attribute !== 'object') return undefined;
  const value = (attribute as { S?: unknown }).S;
  return typeof value === 'string' ? value : undefined;
}

function documentImage(
  item: Record<string, unknown>,
): DocumentImage | undefined {
  const version = textAttribute(item['kvas_version']);
  const snapshot = textAttribute(item['kvas_snapshot']);
  return version === undefined || snapshot === undefined
    ? undefined
    : { version, snapshot };
}

/** @deprecated Use openOrCreateDynamoDbJsonStore. This factory replaces blocking scalars by default. */
export async function openDynamoJson(
  client: DynamoJsonClient,
  tableName: string,
  rootId: string,
  options?: DynamoJsonOptions,
): Promise<AsyncJsonStoreView> {
  return openDynamoDocument(client, tableName, rootId, options, false);
}

async function openDynamoDocument(
  client: DynamoJsonClient,
  tableName: string,
  rootId: string,
  options: DynamoJsonOptions | undefined,
  typedLimitError: boolean,
): Promise<AsyncJsonStoreView> {
  const key = JSON.stringify(rootId);
  if (Buffer.byteLength(key) > 2048)
    throw new RangeError('Encoded DynamoDB root ID exceeds 2,048 bytes');
  const maxAttempts = options?.maxWriteAttempts ?? 4;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError('maxWriteAttempts must be a positive safe integer');
  }
  const maxQueuedWrites = options?.maxQueuedWrites ?? 64;
  if (!Number.isSafeInteger(maxQueuedWrites) || maxQueuedWrites < 0)
    throw new RangeError('maxQueuedWrites must be a nonnegative safe integer');
  const queueId = JSON.stringify([tableName, rootId]);
  const onScalar = options?.onScalar;
  const limits = resolveJsonStoreLimits(options?.limits);
  // The version is a UUID. Subtract the fixed item attributes before admitting writes.
  const maxSnapshotBytes =
    MAX_ITEM_BYTES -
    Buffer.byteLength('root_id' + key + 'kvas_version' + 'kvas_snapshot') -
    36;

  function checkSnapshotBytes(bytes: number) {
    if (bytes <= maxSnapshotBytes) return;
    const message = 'DynamoDB JSON store item exceeds 400 KiB';
    if (typedLimitError)
      throw new DocumentTooLargeError(message, MAX_ITEM_BYTES);
    throw new LegacyDocumentLimitError(message);
  }

  async function find() {
    const { Item } = await client.getItem({
      TableName: tableName,
      Key: { root_id: { S: key } },
      ConsistentRead: true,
    });
    if (!Item) return undefined;
    const image = documentImage(Item);
    if (!image) throw new StoreFormatError('Invalid KVAS DynamoDB item');
    return image;
  }

  async function read() {
    const current = await find();
    if (!current)
      throw new DocumentMissingError('KVAS DynamoDB root no longer exists');
    return current;
  }

  async function write(snapshot: string, expected?: string) {
    const version = randomUUID();
    const item = {
      root_id: { S: key },
      kvas_version: { S: version },
      kvas_snapshot: { S: snapshot },
    };
    checkSnapshotBytes(Buffer.byteLength(snapshot));
    if (expected === undefined) {
      await client.putItem({
        TableName: tableName,
        Item: item,
        ConditionExpression: 'attribute_not_exists(#root)',
        ExpressionAttributeNames: { '#root': 'root_id' },
      });
    } else {
      await client.putItem({
        TableName: tableName,
        Item: item,
        ConditionExpression: '#version = :expected',
        ExpressionAttributeNames: { '#version': 'kvas_version' },
        ExpressionAttributeValues: { ':expected': { S: expected } },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      });
    }
    return { version, snapshot };
  }

  async function prepareEdit<T>(
    edit: (snapshot: string) => SnapshotChange<T>,
    optimistic?: DocumentImage,
  ) {
    if (optimistic) {
      try {
        const change = edit(optimistic.snapshot);
        if (change.snapshot !== undefined)
          return { current: optimistic, ...change };
      } catch {
        // Recheck errors and no-op outcomes on an authoritative read because
        // a conditional write will not verify that the cached image is current.
      }
    }
    const current = await read();
    return { current, ...edit(current.snapshot) };
  }

  const current = await find();
  if (current) {
    loadSnapshot(current.snapshot, onScalar, limits);
  } else {
    const seed = seedSnapshot(options);
    try {
      await write(seed);
    } catch (error) {
      if (!isConflict(error)) {
        if (isUnknownWriteOutcome(error)) throw new DynamoCommitError(error);
        throw error;
      }
      loadSnapshot((await read()).snapshot, onScalar, limits);
    }
  }

  return asyncSnapshotJson(
    async () => (await read()).snapshot,
    <T>(edit: (snapshot: string) => SnapshotChange<T>) =>
      withWriteTurn(client, queueId, maxQueuedWrites, async (queue) => {
        let optimistic = queue.image;
        delete queue.image;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const { current, result, snapshot } = await prepareEdit(
            edit,
            optimistic,
          );
          if (snapshot === undefined) return result;
          try {
            queue.image = await write(snapshot, current.version);
            return result;
          } catch (error) {
            // The first request may have committed before the client retried it.
            if (isUnknownWriteOutcome(error))
              throw new DynamoCommitError(error);
            // Only a definitive condition failure is safe to replay.
            if (!isConflict(error)) throw error;
            const item = (error as ServiceError).Item;
            optimistic =
              item && textAttribute(item['root_id']) === key
                ? documentImage(item)
                : undefined;
          }
          if (attempt + 1 < maxAttempts) {
            await setTimeout(Math.random() * Math.min(10 * 2 ** attempt, 250));
          }
        }
        throw new DynamoWriteConflictError();
      }),
    onScalar,
    limits,
    (node) => {
      // A scalar payload alone cannot be larger than either stored format.
      if (node.kind === 'leaf')
        checkSnapshotBytes(jsonPrimitiveBytes(node.value));
    },
    options?.snapshotFormat,
    () =>
      checkQueueCapacity(
        writeQueues.get(client)?.get(queueId),
        maxQueuedWrites,
      ),
  );
}

export interface DynamoDbJsonStoreOptions
  extends JsonStoreOptions,
    SnapshotFormatOptions {
  /** Existing table with the string partition key root_id and no sort key. */
  tableName: string;
  /** Document identifier, up to 2048 bytes after JSON encoding. */
  documentId: string;
  /** Maximum attempts per write, including the first. Defaults to 4. */
  maxWriteAttempts?: number | undefined;
  /** Maximum waiting writes for one client and document. Defaults to 64. */
  maxQueuedWrites?: number | undefined;
}

/** Opens or creates a document using the caller-owned client. Disable client transport retries. */
export async function openOrCreateDynamoDbJsonStore(
  client: DynamoJsonClient,
  options: DynamoDbJsonStoreOptions,
): Promise<AsyncJsonStoreView> {
  const settings = Object.assign(toJsonOptions(options), {
    maxWriteAttempts: options.maxWriteAttempts,
    snapshotFormat: options.snapshotFormat,
    maxQueuedWrites: options.maxQueuedWrites,
  });
  return openDynamoDocument(
    client,
    options.tableName,
    options.documentId,
    settings,
    true,
  );
}

export const dynamoStorageAdapter = defineStorageAdapter({
  backend: 'dynamodb',
  client: 'aws-sdk',
  format: 'whole-tree-as-json-text',
  open: (options: DynamoDbJsonStoreOptions & { client: DynamoJsonClient }) =>
    openOrCreateDynamoDbJsonStore(options.client, options),
});
