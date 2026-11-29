import {
  DynamoWriteConflictError,
  DynamoCommitError,
} from '../json/backend-errors';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import {
  asyncSnapshotJson,
  loadSnapshot,
  seedSnapshot,
} from '../json/snapshot';
import type { SnapshotChange } from '../json/snapshot';
import type { AsyncJsonStoreView } from '../json/store';
import { toJsonOptions } from '../json/types';
import type { JsonOptions, JsonStoreOptions } from '../json/types';
import {
  DocumentMissingError,
  DocumentTooLargeError,
  StoreFormatError,
} from '../tree/errors';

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
  }): Promise<unknown>;
}

/** @deprecated Use DynamoDbJsonStoreOptions with openOrCreateDynamoDbJsonStore. */
export interface DynamoJsonOptions extends JsonOptions {
  /** Maximum conditional-write attempts per operation, including the first. */
  maxWriteAttempts?: number | undefined;
}

export {
  DynamoWriteConflictError,
  DynamoCommitError,
} from '../json/backend-errors';

class LegacyDocumentLimitError extends RangeError {}

interface ServiceError {
  name?: string;
  $metadata?: { attempts?: number; httpStatusCode?: number };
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
  const maxAttempts = options?.maxWriteAttempts ?? 16;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError('maxWriteAttempts must be a positive safe integer');
  }
  const onScalar = options?.onScalar;

  async function find() {
    const { Item } = await client.getItem({
      TableName: tableName,
      Key: { root_id: { S: key } },
      ConsistentRead: true,
    });
    if (!Item) return undefined;
    const version = textAttribute(Item['kvas_version']);
    const snapshot = textAttribute(Item['kvas_snapshot']);
    if (version === undefined || snapshot === undefined)
      throw new StoreFormatError('Invalid KVAS DynamoDB item');
    return { version, snapshot };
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
    const itemBytes = Object.entries(item).reduce(
      (sum, [name, value]) =>
        sum + Buffer.byteLength(name) + Buffer.byteLength(value.S),
      0,
    );
    if (itemBytes > 400 * 1024) {
      const message = 'DynamoDB JSON store item exceeds 400 KiB';
      if (typedLimitError) throw new DocumentTooLargeError(message, 400 * 1024);
      throw new LegacyDocumentLimitError(message);
    }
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
      });
    }
  }

  const current = await find();
  if (current) {
    loadSnapshot(current.snapshot, onScalar);
  } else {
    const seed = seedSnapshot(options);
    try {
      await write(seed);
    } catch (error) {
      if (!isConflict(error)) {
        if (isUnknownWriteOutcome(error)) throw new DynamoCommitError(error);
        throw error;
      }
      loadSnapshot((await read()).snapshot, onScalar);
    }
  }

  return asyncSnapshotJson(
    async () => (await read()).snapshot,
    async <T>(edit: (snapshot: string) => SnapshotChange<T>) => {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const current = await read();
        const { result, snapshot } = edit(current.snapshot);
        if (snapshot === undefined) return result;
        try {
          await write(snapshot, current.version);
          return result;
        } catch (error) {
          // The first request may have committed before the client retried it.
          if (isUnknownWriteOutcome(error)) throw new DynamoCommitError(error);
          // Only a definitive condition failure is safe to replay.
          if (!isConflict(error)) throw error;
        }
        if (attempt + 1 < maxAttempts) {
          await setTimeout(Math.random() * Math.min(2 ** attempt, 32));
        }
      }
      throw new DynamoWriteConflictError();
    },
    onScalar,
  );
}

export interface DynamoDbJsonStoreOptions extends JsonStoreOptions {
  /** Existing table with the string partition key root_id and no sort key. */
  tableName: string;
  /** Document identifier, up to 2048 bytes after JSON encoding. */
  documentId: string;
  /** Maximum attempts per write, including the first. Defaults to 16. */
  maxWriteAttempts?: number | undefined;
}

/** Opens or creates a document using the caller-owned client. Disable client transport retries. */
export async function openOrCreateDynamoDbJsonStore(
  client: DynamoJsonClient,
  options: DynamoDbJsonStoreOptions,
): Promise<AsyncJsonStoreView> {
  const settings = Object.assign(toJsonOptions(options), {
    maxWriteAttempts: options.maxWriteAttempts,
  });
  return openDynamoDocument(
    client,
    options.tableName,
    options.documentId,
    settings,
    true,
  );
}
