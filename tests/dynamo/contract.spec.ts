import { DynamoDB, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { randomUUID } from 'node:crypto';
import {
  DocumentTooLargeError,
  DynamoCommitError,
  openDynamoJson,
  storageAdapters,
  openOrCreateDynamoDbJsonStore,
} from '../../src';
import { jsonContract } from '../contracts/json';

const endpoint = process.env['KVAS_TEST_DYNAMODB_ENDPOINT'];
if (!endpoint)
  throw new Error(
    'Set KVAS_TEST_DYNAMODB_ENDPOINT to a DynamoDB Local instance',
  );
const client = new DynamoDB({
  endpoint,
  region: 'us-east-1',
  maxAttempts: 1,
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
});
const table = 'kvas-test-' + randomUUID();

beforeAll(async () => {
  await client.createTable({
    TableName: table,
    BillingMode: 'PAY_PER_REQUEST',
    KeySchema: [{ AttributeName: 'root_id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'root_id', AttributeType: 'S' }],
  });
  await waitUntilTableExists(
    { client, minDelay: 1, maxDelay: 2, maxWaitTime: 10 },
    { TableName: table },
  );
});

afterAll(async () => {
  try {
    await client.deleteTable({ TableName: table });
  } finally {
    client.destroy();
  }
});

jsonContract('DynamoDB', (options) =>
  openDynamoJson(client, table, randomUUID(), options),
);

test('named DynamoDB factories reject blocking scalars by default', async () => {
  const store = await storageAdapters[
    'dynamodb_aws-sdk_whole-tree-as-json-text'
  ].open({
    client,
    tableName: table,
    documentId: randomUUID(),
    seedIfMissing: { title: 'keep' },
  });
  await expect(
    store.insertChildWithGeneratedKey(['title'], 'new'),
  ).rejects.toMatchObject({ reason: 'blocked-by-scalar' });
  expect(await store.readSnapshot()).toEqual({ title: 'keep' });
});

test('conditional writes preserve both racing sibling writes and allocate distinct keys', async () => {
  const id = randomUUID();
  const [left, right] = await Promise.all([
    openDynamoJson(client, table, id, { initial: { left: true } }),
    openDynamoJson(client, table, id, { initial: { right: true } }),
  ]);
  const seed = await left.get([]);
  expect([{ left: true }, { right: true }]).toContainEqual(seed);
  expect(await right.get([])).toEqual(seed);
  await Promise.all([
    left.set(['shared', 'left'], 1),
    right.set(['shared', 'right'], 2),
  ]);
  expect(await left.get(['shared'])).toEqual({ left: 1, right: 2 });
  const keys = await Promise.all([
    left.push(['queue'], 'left'),
    right.push(['queue'], 'right'),
  ]);
  expect(new Set(keys)).toEqual(new Set([0, 1]));
  expect(await right.get(['queue', keys[0]!])).toBe('left');
  expect(await right.get(['queue', keys[1]!])).toBe('right');
});

test('an oversized update leaves the previously committed root intact', async () => {
  const store = await openOrCreateDynamoDbJsonStore(client, {
    tableName: table,
    documentId: randomUUID(),
    seedIfMissing: { small: true },
  });
  await expect(store.set(['large'], 'x'.repeat(400 * 1024))).rejects.toThrow(
    DocumentTooLargeError,
  );
  expect(await store.get([])).toEqual({ small: true });
  const compatible = await openDynamoJson(client, table, randomUUID());
  await expect(
    compatible.set(['large'], 'x'.repeat(400 * 1024)),
  ).rejects.toBeInstanceOf(RangeError);
});

test('compact snapshots fit a document whose v1 representation exceeds the DynamoDB limit', async () => {
  const seedIfMissing = { items: new Array<number>(15_000).fill(1) };
  const documentId = randomUUID();
  await expect(
    openOrCreateDynamoDbJsonStore(client, {
      tableName: table,
      documentId,
      seedIfMissing,
    }),
  ).rejects.toBeInstanceOf(DocumentTooLargeError);

  const compact = await openOrCreateDynamoDbJsonStore(client, {
    tableName: table,
    documentId,
    seedIfMissing,
    snapshotFormat: 'compact-v2',
  });
  expect(await compact.readSnapshot(['items', 14_999])).toBe(1);
  const reopened = await openDynamoJson(client, table, documentId);
  await reopened.set(['items', 14_999], 2);
  expect(await compact.readSnapshot(['items', 14_999])).toBe(2);
});

test.each([
  'ConditionalCheckFailedException',
  'ProvisionedThroughputExceededException',
])(
  'an SDK retry ending in %s does not replay a committed push',
  async (name) => {
    const id = randomUUID();
    const observer = await openDynamoJson(client, table, id);
    const writer = await openDynamoJson(
      {
        getItem: (input) => client.getItem(input),
        async putItem(input) {
          await client.putItem(input);
          try {
            return await client.putItem(input);
          } catch (error) {
            throw Object.assign(error as Error, {
              name,
              $metadata: { attempts: 2, httpStatusCode: 400 },
            });
          }
        },
      },
      table,
      id,
    );
    await expect(writer.push(['queue'], 'once')).rejects.toBeInstanceOf(
      DynamoCommitError,
    );
    expect(await observer.get(['queue'])).toEqual(['once']);
  },
);

test('writes across handles sharing a client avoid redundant conditional requests', async () => {
  let reads = 0;
  let writes = 0;
  const observed = {
    getItem(input: Parameters<typeof client.getItem>[0]) {
      reads++;
      return client.getItem(input);
    },
    putItem(input: Parameters<typeof client.putItem>[0]) {
      writes++;
      return client.putItem(input);
    },
  };
  const id = randomUUID();
  const first = await openDynamoJson(observed, table, id);
  const second = await openDynamoJson(observed, table, id);
  reads = writes = 0;
  const keys = await Promise.all([
    first.push(['queue'], 'one'),
    second.push(['queue'], 'two'),
    first.push(['queue'], 'three'),
    second.push(['queue'], 'four'),
  ]);
  expect(keys).toEqual([0, 1, 2, 3]);
  expect({ reads, writes }).toEqual({ reads: 1, writes: 4 });
});

test('a full local document queue rejects before a request and reopens after completion', async () => {
  const store = await openOrCreateDynamoDbJsonStore(client, {
    tableName: table,
    documentId: randomUUID(),
    maxQueuedWrites: 0,
  });

  const first = store.insertChildWithGeneratedKey(['queue'], 'first');
  await expect(
    store.insertChildWithGeneratedKey(['queue'], {
      get expensive(): never {
        throw new Error('payload getter was invoked');
      },
    }),
  ).rejects.toMatchObject({
    name: 'DynamoWriteQueueFullError',
    maxQueuedWrites: 0,
  });
  expect(await first).toBe(0);
  expect(await store.insertChildWithGeneratedKey(['queue'], 'next')).toBe(1);
  expect(await store.readSnapshot(['queue'])).toEqual(['first', 'next']);
});

test('a conditional conflict reuses the returned snapshot when rebasing', async () => {
  const documentId = randomUUID();
  const other = await openOrCreateDynamoDbJsonStore(client, {
    documentId,
    tableName: table,
  });
  let reads = 0;
  let writes = 0;
  const store = await openOrCreateDynamoDbJsonStore(
    {
      getItem(input) {
        reads++;
        return client.getItem(input);
      },
      async putItem(input) {
        if (++writes === 1) await other.set(['concurrent'], true);
        return client.putItem(input);
      },
    },
    { documentId, tableName: table },
  );
  reads = 0;
  await store.set(['requested'], true);
  expect({ reads, writes }).toEqual({ reads: 1, writes: 2 });
  expect(await other.readSnapshot()).toEqual({
    concurrent: true,
    requested: true,
  });
});

test('a queued no-op is rechecked after another client changes the document', async () => {
  const documentId = randomUUID();
  const other = await openOrCreateDynamoDbJsonStore(client, {
    documentId,
    tableName: table,
  });
  let added = false;
  const store = await openOrCreateDynamoDbJsonStore(
    {
      getItem: (input) => client.getItem(input),
      async putItem(input) {
        const result = await client.putItem(input);
        if (!added) {
          added = true;
          await other.set(['late'], true);
        }
        return result;
      },
    },
    { documentId, tableName: table },
  );

  const first = store.set(['first'], true);
  const second = store.delete(['late']);
  await first;
  expect(await second).toBe(true);
  expect(await other.readSnapshot()).toEqual({ first: true });
});
