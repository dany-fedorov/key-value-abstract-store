# KVAS

**Set a nested JSON value in one call. KVAS creates the missing parents.**

```ts
import { createAsyncMemoryJsonStore } from 'key-value-abstract-store';

const store = createAsyncMemoryJsonStore();
await store.set(['users', 'ada', 'theme'], 'dark');
console.log(await store.readSnapshot(['users', 'ada'])); // { theme: 'dark' }
```

Use the same async TypeScript API with memory in tests and a file, SQLite, PostgreSQL, or DynamoDB in production. The generic tree API supports your own keys, branch metadata, and leaf values. [Generic trees and custom drivers](#generic-trees-and-custom-drivers)

```sh
npm install key-value-abstract-store@^0.4.0
```

## Examples

### Scope a view and append an item

```ts
import { createMemoryJsonStore } from 'key-value-abstract-store';

const store = createMemoryJsonStore();
const user = store.viewAt(['users', 'ada']);

user.set(['preferences', 'theme'], 'dark');
const draftKey = user.insertChildWithGeneratedKey(['drafts'], { title: 'First draft' });
user.set(['drafts', draftKey, 'title'], 'Ready for review');

console.log(user.readSnapshot());
// { preferences: { theme: 'dark' }, drafts: [{ title: 'Ready for review' }] }
```

### Use the same code in a test and on disk

```ts
import { createAsyncMemoryJsonStore, openOrCreateFileJsonStore } from 'key-value-abstract-store';
import type { AsyncJsonStoreView } from 'key-value-abstract-store';

async function setTheme(store: AsyncJsonStoreView, theme: string) {
  await store.set(['preferences', 'theme'], theme);
  return store.readSnapshot(['preferences', 'theme']);
}

await setTheme(createAsyncMemoryJsonStore(), 'light');
await setTheme(await openOrCreateFileJsonStore('./settings.kvas.json'), 'dark');
```

### Navigate a tree of binary data

```ts
import { leaf, createAsyncMemoryTree } from 'key-value-abstract-store';

const tree = createAsyncMemoryTree<string, Uint8Array, 'directory'>({
  rootBranchMetadata: 'directory',
  metadataForImplicitBranch: () => 'directory',
});
await tree.set(['assets', 'logo'], leaf(Uint8Array.of(1, 2)));
await tree.set(['assets', 'banner'], leaf(Uint8Array.of(3, 4)));

const assets = tree.viewAt(['assets']);
for await (const name of assets.childKeys()) console.log(name);
const logo = await assets.inspectNode(['logo']);
if (logo.kind === 'leaf') console.log(logo.value.byteLength);
```

## API reference

### JSON stores

`SyncJsonStoreView` returns values directly. `AsyncJsonStoreView` returns promises, with async iterables for tree keys. Both create a scoped view synchronously with `viewAt(path)`.

| Method | Result |
| --- | --- |
| `readSnapshot(path?)` | A detached subtree or `undefined` if the path is absent. A stored `null` is returned as `null`. |
| `set(path, value)` | Replaces the value and returns void. Missing parents are created as needed. |
| `delete(path)` | Returns whether a value was removed. |
| `insertChildWithGeneratedKey(parentPath, value)` | Adds a child and returns its generated key. A missing collection becomes an array. |
| `viewAt(path)` | A live view relative to the path. Creating the view performs no I/O. |
| `viewPath` | The root-relative path of this view. An empty path identifies the absolute root. |
| `inspectNode(path?)` | A missing result, leaf value, or branch metadata. |
| `childKeys(path?)` | An iterable of immediate present keys in unspecified order. |
| `tree` | The tree interface for the same data and scope, including methods for explicit node inputs. |

Paths are arrays of literal segments. Strings address object properties, so `'0'` and `'a.b'` are literal keys. Numbers address array indexes within the configured length limit. A segment that does not match an existing container raises `TreePathError`. A write through an existing scalar, or an insertion into one, rejects by default. Set `whenScalarBlocksWrite: 'replace'` to allow the write to replace the blocking scalar. Setting a value directly at an existing scalar's path replaces it in either mode. Convert a numeric identifier with `String(userId)` when it represents an object property.

An empty path addresses the current view. At the absolute root, `set([])` raises `RootReplacementError` and `delete([])` returns false. `readSnapshot()` reads the document, and `insertChildWithGeneratedKey([], value)` inserts into it. A scoped root can be replaced or deleted.

Deleting an array index leaves a hole without shifting subsequent indexes or reducing the array length. Generated-key insertion into an array returns the previous length. Insertion into an object returns a decimal string one greater than the largest present canonical decimal key, starting at `'0'` if there are none. Object keys such as `'01'` do not affect allocation. A later insertion can reuse the highest object key after its deletion. JSON serialization turns array holes into `null`.

Use `seedIfMissing` to set the initial object or array. Existing documents ignore the seed. An unseeded document starts as `{}`. Values must be plain objects, arrays, strings, finite numbers, booleans, or `null`. KVAS accepts sparse arrays and rejects cycles, explicit `undefined`, and other values with `InvalidNodeError`. Inputs can be readonly. Results are detached and mutable. An individual write is atomic within its document. A sequence such as reading a counter and then setting a new value can race with another writer.

A missing node has no child keys. Enumerating a leaf raises `TreePathError`, with async errors delivered during iteration. Request a new iterable for another pass.

JSON store factories accept `limits` for the operations that use that handle. The defaults are `maxDepth: 256` for absolute paths and subtree depth, `maxNodes: 100_000` for a single write input, snapshot read, or key enumeration, `maxBytes: 16 * 1024 * 1024` for UTF-8 keys and values, and `maxArrayLength: 1_000_000` for the logical length including holes. Filesystem, SQLite, and DynamoDB also apply `maxBytes` to the persisted snapshot. Limits are positive integers. `maxDepth` supports up to 1,024, and `maxArrayLength` supports up to 4294967295. Older stored documents that exceed the defaults may require a higher limit to read or edit. For snapshot backends, reshape documents deeper than 1,024 with the prior version before upgrading. Configure service-level quotas separately when users can create many documents or grow them through multiple requests.

### Choose a backend

| Backend | Factory | Best fit |
| --- | --- | --- |
| Memory | `createMemoryJsonStore(options?)` or `createAsyncMemoryJsonStore(options?)` | Tests, temporary state, and tools that can keep their data in process |
| Filesystem | `await openOrCreateFileJsonStore(filePath, options?)` | Local CLI state and small documents |
| SQLite | `openOrCreateSqliteJsonStore(db, { documentId, ...options })` | Embedded applications that already use SQLite or need multiple named documents |
| PostgreSQL | `await openOrCreatePostgresJsonStore(pool, { documentId, ...options })` | Shared databases and large trees where shallow reads should avoid loading the whole document |
| DynamoDB | `await openOrCreateDynamoDbJsonStore(client, { tableName, documentId, ...options })` | Small documents in AWS applications using DynamoDB |

Filesystem, SQLite, and DynamoDB load the encoded document for each operation, including key listing. They reuse the parsed read snapshot within a handle when the stored content matches. Their encoding preserves holes and array length separately from present values. A mutation still rewrites the encoded document. The default PostgreSQL layout stores individual nodes. Inspection reads the selected node, key iteration selects its immediate keys, and a subtree read loads its descendants.

Use the memory stores and generic trees in browser bundles. The browser catalog omits the file and DynamoDB adapters. The file and DynamoDB adapters in this package use Node.js APIs, and the SQLite and PostgreSQL adapters require a compatible database connection.

SQLite, the KVAS-managed PostgreSQL layouts, and DynamoDB store the JSON-encoded form of each document ID in their own storage, including the quotes around a string.

In a multi-tenant service, authorize the selected document ID against the authenticated tenant before you open or create it. Apply the same authorization if you accept a file identifier, and map it to an application-controlled path. For database-enforced separation on a shared PostgreSQL database, use a runtime role distinct from the schema owner and apply policies to the tables your adapter uses (both roots and nodes for row-per-node).

#### Select a storage adapter

Choose the adapter when opening the store. Pass the returned JSON or tree view to application code. Each adapter declares its `backend`, `client`, and `format`. Its catalog ID joins those names with underscores and matches its directory under `src/implementations/`.

For direct adapter imports, use `key-value-abstract-store/implementations/<adapter-id>`. If you previously imported from a path such as `key-value-abstract-store/dynamo/adapter`, switch to the package root or the matching adapter directory.

A Node process that only uses memory can load the memory module directly to avoid initializing the adapter catalog and other backends. The explicit `index.js` path works in both CommonJS and native ES modules.

```ts
import { createMemoryJsonStore } from 'key-value-abstract-store/implementations/memory_js_map-per-branch/index.js';

const store = createMemoryJsonStore();
```

| Adapter ID | What you will find in storage |
| --- | --- |
| `memory_js_map-per-branch` | A JavaScript Map for each branch's children |
| `file_node-fs_whole-tree-as-json-text` | A file containing the entire encoded tree |
| `sqlite_node-sqlite_whole-tree-as-json-text` | A SQLite TEXT column containing the same encoded tree |
| `dynamodb_aws-sdk_whole-tree-as-json-text` | A DynamoDB item with the same encoded tree in a string attribute |
| `postgres_pg_row-per-node` | A row for each branch or leaf, with a link to its parent |
| `postgres_postgresjs_row-per-node` | The same rows, accessed with the `postgres` npm client |
| `postgres_pg_document-in-jsonb-column` | A queryable JSONB document in one row, with metadata for sparse arrays |
| `postgres_pg_paths-mapped-to-columns` | Scalar values in the application columns you explicitly map |

For example, to query a stored profile from SQL, choose the JSONB adapter. The row-per-node adapter fits applications that often list a branch's children without reading the whole document.

```ts
import { Pool } from 'pg';
import { installPostgresJsonbSchema, storageAdapters } from 'key-value-abstract-store';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  await installPostgresJsonbSchema(pool);
  const adapter = storageAdapters['postgres_pg_document-in-jsonb-column'];
  const profiles = await adapter.open({ pool, documentId: 'profiles' });
  await profiles.set(['ada', 'name'], 'Ada');
  const result = await pool.query(
    "SELECT document #>> '{ada,name}' AS name FROM kvas.jsonb_documents WHERE root_id = $1",
    [JSON.stringify('profiles')],
  );
  console.log(result.rows[0].name); // Ada
} finally {
  await pool.end();
}
```

Changing the client for `row-per-node` reopens the same data. Install its schema with `installPostgresSchema(pool)` for pg or `installPostgresJsSchema(sql)` for Postgres.js. Open the latter with `storageAdapters['postgres_postgresjs_row-per-node'].open({ sql, documentId })`. Use a Postgres.js pool with default incoming column, row, and value decoding and array type discovery enabled. Outgoing-only naming transforms are supported. Changing the format selects different storage. To migrate documents between full JSON adapters, read from the source and seed a **new** destination document. Preserve the in-memory result during transfer so sparse array holes survive.

**JSONB** stores ordinary objects and dense arrays directly. Sparse arrays use objects keyed by the present indexes, with a metadata tree in the `sparse_arrays` column that records their logical lengths. A document containing NUL or an isolated UTF-16 surrogate in a string or property name uses an escaped snapshot string for the entire document. KVAS restores the original values when reading. Each operation reads the document, and a write locks the row and replaces its contents in a transaction. Whole-document limits apply. SQL writers changing sparse array structure must keep both columns consistent.

**Mapped columns** work with an existing table and a unique row key. Provide literal paths, SQL column names, and column types (`text`, `integer` for int4, or `boolean`). The result exposes a readable generic tree and explicit column writes. SQL NULL is a present leaf. A missing row inspects as missing. Writes require the row to exist.

Use `readColumns(paths)` to read multiple mapped values in one query. It returns values in the requested order, or `undefined` if the row is absent.

```ts
const contacts = storageAdapters['postgres_pg_paths-mapped-to-columns'].open({
  pool, schema: 'public', table: 'contacts', keyColumn: 'id', keyValue: 42,
  columns: [
    { path: ['profile', 'name'], column: 'display_name', type: 'text' },
    { path: ['active'], column: 'active', type: 'boolean' },
  ],
});
await contacts.setColumns([
  { path: ['profile', 'name'], value: 'Ada' },
  { path: ['active'], value: true },
]);
console.log(await contacts.tree.inspectNode(['profile', 'name']));
// { kind: 'leaf', value: 'Ada' }
```

#### Implement a storage adapter

Use `defineStorageAdapter` to give your implementation a typed `open(options)` function and a derived ID. Applications can keep their own catalog alongside the built-ins. For a backend that stores whole documents, implement two operations on one initialized document:

- `read()` returns the latest committed snapshot string.
- `update(edit)` calls the supplied edit with the current string, atomically persists its optional replacement, then returns its result. An edit that throws must leave the old value intact. For a shared database, use a transaction or a conditional write that reruns the edit after a conflict.

```ts
import { createJsonSnapshot, createSyncJsonStoreFromSnapshotStorage, defineStorageAdapter } from 'key-value-abstract-store';
import type { JsonStoreOptions } from 'key-value-abstract-store';

// A single-process example. Each open creates one independent document.
const adapter = defineStorageAdapter({
  backend: 'memory', client: 'js', format: 'whole-tree-as-json-text',
  open(options?: JsonStoreOptions) {
    let text = createJsonSnapshot(options);
    return createSyncJsonStoreFromSnapshotStorage({
      read: () => text,
      update(edit) {
        const change = edit(text);
        if (change.snapshot !== undefined) text = change.snapshot;
        return change.result;
      },
    }, options);
  },
});
const store = adapter.open();
store.set(['profile', 'name'], 'Ada');
```

A snapshot is versioned JSON text containing the root node and its descendants. An array records its length and present indexes separately, so an absent index survives a round trip alongside a stored null. For asynchronous storage use `createAsyncJsonStoreFromSnapshotStorage`. For native path operations implement `SyncJsonDriver` or `AsyncJsonDriver` and use `createSyncJsonStoreFromDriver` or `createAsyncJsonStoreFromDriver`. Generic tree adapters can return a tree directly from the existing tree driver factories. [Generic trees and custom drivers](#generic-trees-and-custom-drivers)

File, SQLite, DynamoDB, and custom snapshot storage can opt into `snapshotFormat: 'compact-v2'`. This stores the JSON document and sparse-array metadata instead of tagging each node. New documents use v1 by default, and an edit retains the format already stored unless you specify one. To convert a document, open it with the desired format and perform a write. Clients that only understand v1 need to upgrade before opening v2 data.

#### Filesystem

`openOrCreateFileJsonStore` opens one root at a regular file in an existing directory. KVAS manages the file format and serializes cooperating writers with a sibling `.kvas-lock` directory. It syncs a temporary file and atomically replaces the snapshot, so readers see the previous or next complete document. On systems that support directory synchronization, KVAS syncs the parent after rename.

`FileJsonStoreOptions.lockTimeoutMs` defaults to 5000. Use a local filesystem that supports atomic rename and directory creation, and use the same file path across writers. Keep the snapshot and its parent directory under application control, with write access limited to cooperating writers. After a crash, stop all cooperating writers before removing a leftover empty lock directory.

If a post-rename sync or lock cleanup fails, the operation can raise `FileCommitError`. Re-read the snapshot before retrying a write.

#### SQLite

Use `asAsyncJsonStore(store)` to pass a synchronous SQLite store to code that expects the async interface. SQLite calls block while the connection executes them. Run the store on a dedicated worker if your service needs to keep its main event loop responsive while SQLite waits for a lock.

This example uses the built-in `node:sqlite` API on Node 24.

```ts
import { DatabaseSync } from 'node:sqlite';
import { openOrCreateSqliteJsonStore } from 'key-value-abstract-store';

const db = new DatabaseSync('app.db');
try {
  db.exec('PRAGMA busy_timeout = 5000');
  const store = openOrCreateSqliteJsonStore(db, { documentId: 'settings' });
  store.set(['theme'], 'dark');
} finally {
  db.close();
}
```

Pass a synchronous connection with `exec` and `prepare`, such as Node's `DatabaseSync`. KVAS creates `kvas_json_roots` and prepares edits before acquiring the database writer lock. If another writer changes the document in between, KVAS applies the edit again against the latest snapshot inside the transaction. SQLite allows one writer per database. Configure the connection's busy timeout for your workload, call the store outside existing transactions on that connection, and close the connection when finished.

The first open of an older SQLite database adds a revision column and a trigger that also tracks writes from older KVAS clients. This one-time schema update requires SQLite's writer lock.

#### PostgreSQL

Install the client with `npm install pg`.

```ts
import { Pool } from 'pg';
import { installPostgresSchema, openOrCreatePostgresJsonStore } from 'key-value-abstract-store';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  await installPostgresSchema(pool);
  const store = await openOrCreatePostgresJsonStore(pool, { documentId: 'settings' });
  await store.set(['theme'], 'dark');
} finally {
  await pool.end();
}
```

Run `installPostgresSchema(pool)` before opening a root, using a role that can create the schema and indexes. Run it again when upgrading an existing database to install the generated-key index and long-key cache. On a large database, schedule the one-time index build to account for PostgreSQL's normal index-build locking. Root IDs support up to 1,024 bytes when JSON-encoded.

KVAS queues same-document writes through the same pool before checking out a connection. `maxQueuedWrites` defaults to 128 and `writeQueueTimeoutMs` defaults to 5000. Writes lock the document in the database across processes. Set `lockTimeoutMs` and `statementTimeoutMs` to control individual statements, with defaults of 5000 and 30000. Configure the caller's pool acquisition timeout separately.

PostgreSQL and DynamoDB can reject a full write queue before validating the value being written. PostgreSQL also supports `prepareStatements: true` on a connection pool that preserves or supports named prepared statements.

PostgreSQL key iteration collects a bounded list in one database snapshot and releases the connection before yielding keys. You can read a child through the same pool while consuming the iterator.

The row-per-node writer reserves node IDs in batches. Grant a separate runtime role `USAGE` on `kvas.nodes_id_seq` and read and write access to `kvas.long_decimal_maxima`. Apply the same document access policies to the cache table when using row-level security.

If a connection fails during commit, the store can throw `PostgresCommitError`. Re-read the stored state before retrying a write.

#### DynamoDB

Install the client with `npm install @aws-sdk/client-dynamodb`.

```ts
import { DynamoDB } from '@aws-sdk/client-dynamodb';
import { openOrCreateDynamoDbJsonStore } from 'key-value-abstract-store';

const client = new DynamoDB({ maxAttempts: 1 });
try {
  const store = await openOrCreateDynamoDbJsonStore(client, {
    tableName: 'kvas-settings',
    documentId: 'settings',
  });
  await store.set(['theme'], 'dark');
} finally {
  client.destroy();
}
```

Create a table with a string partition key named `root_id` and no sort key. Each root occupies one item. The DynamoDB 400 KiB item limit includes the encoded document, keys, and metadata. Root IDs support up to 2,048 bytes when JSON-encoded.

KVAS uses strongly consistent reads and conditional writes. Handles sharing a client serialize writes for the same table and document. Up to `maxQueuedWrites` writes can wait behind the active write, with a default of 64. Additional writes raise `DynamoWriteQueueFullError`. Conflicts between clients or processes are retried up to `maxWriteAttempts` total attempts, with a default of four. Exhausted conflicts raise `DynamoWriteConflictError`. Configure the supplied client to attempt each request once, so KVAS can distinguish contention from transport failures. An uncertain update can raise `DynamoCommitError`. An uncertain commit from any backend can be caught as `CommitOutcomeUnknownError`. Re-read and reconcile the state before retrying. A concurrent update can make it impossible to tell who wrote the current value.

For a global table with multi-Region eventual consistency, access each root from one Region. Competing writes in different Regions can both succeed locally before replication resolves the conflict. [DynamoDB global table consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/V2globaltables_HowItWorks.html)

### Errors

| Error | Meaning |
| --- | --- |
| `TreePathError` | A path or target cannot support the operation. See `reason` and the absolute `failingPath`. |
| `InvalidNodeError` | The supplied value cannot be stored. `inputPath` identifies the failing part when available. |
| `RootReplacementError` | The operation tried to replace the absolute root. |
| `StoreFormatError` | The stored data or version cannot be read. |
| `DocumentMissingError` | The document was removed after it was opened. |
| `DocumentTooLargeError` | The encoded document exceeds the backend's limit. |
| `JsonStoreLimitError` | A JSON operation exceeded a configured resource limit. See `limit` and `maximum`. |
| `FileLockTimeoutError` | The caller could not acquire the file lock before the timeout. |
| `DynamoWriteConflictError` | Every conditional write attempt conflicted. |
| `DynamoWriteQueueFullError` | The client already has the maximum number of waiting writes for the document. |
| `CommitOutcomeUnknownError` | A write may have committed. Re-read and reconcile before retrying. |

### Generic trees and custom drivers

| Operation | Result |
| --- | --- |
| `inspectNode(path?)` | `{ kind: 'missing' }`, `{ kind: 'leaf', value }`, or `{ kind: 'branch', branchKind }`. |
| `childKeys(path?)` | An iterable of immediate keys. A missing node yields no keys, and a leaf raises `TreePathError`. Key order is unspecified. |
| `viewAt(path)` | A view with the same read, write, and allocation capabilities as the parent. |
| `set(path, input)` | Replaces a node on a writable tree. Use `leaf(value)` for opaque data or `branch(metadata, entries)` for a subtree. |
| `delete(path)` | Removes a node and its descendants on a writable tree, returning a boolean. |
| `insertChildWithGeneratedKey(parentPath, input)` | Returns the allocated key on trees whose drivers support allocation. |

`createMemoryTree` and `createAsyncMemoryTree` accept a `rootBranchMetadata` and a `metadataForImplicitBranch({ branchPath, childKey })` function that selects branch metadata for missing parents. Generic memory trees retain opaque leaf values by reference, including `undefined` or binary data. The callback receives the absolute path of the implicit branch and its immediate child key. Generic memory writes reject a blocking leaf by default. Pass `whenLeafBlocksWrite: 'replace'` to allow replacing the leaf with a branch. Include key and leaf types in the factory call or the receiving variable when the metadata callback alone cannot infer them.

A generic tree can store a subtree with `branch(metadata, entries)`. Reads are shallow, so use a traversal to read the descendants you need. The built-in JSON drivers provide the separate snapshot API.

Wrap a custom driver with `createSyncTreeFromDriver(driver)` or `createAsyncTreeFromDriver(driver)`. Drivers receive full root-relative paths, and they define the supported keys and branch rules. A read-only driver supplies `inspect` and `keys`. Add `set` and `delete` for writes and `push` for key allocation. Sync drivers return ordinary values and iterables. Async drivers return promises and async iterables.

```ts
import { createAsyncTreeFromDriver } from 'key-value-abstract-store';

const tree = createAsyncTreeFromDriver({
  async inspect(absolutePath: readonly string[]) {
    return { kind: 'leaf', value: absolutePath.join('/') } as const;
  },
  async *keys(_absolutePath: readonly string[]) {},
});

await tree.viewAt(['assets']).inspectNode(['logo']);
// { kind: 'leaf', value: 'assets/logo' }
```

## Development

Use pnpm 7 with the checked-in lockfile. The SQLite integration tests use `node:sqlite` on Node 24 or newer. Point the PostgreSQL and DynamoDB suites at disposable services.

```sh
pnpm install --frozen-lockfile
pnpm run test --runInBand
pnpm run test:sqlite --runInBand
KVAS_TEST_DATABASE_URL=postgresql://localhost/kvas_test pnpm run test:postgres --runInBand
KVAS_TEST_DYNAMODB_ENDPOINT=http://localhost:8000 pnpm run test:dynamo --runInBand
pnpm exec tsc --noEmit -p tsconfig.json
pnpm run build
node scripts/check-package.cjs
```

To test from a checkout before a release, run `pnpm run build` and `npm pack ./dist`, then install the resulting tarball in your application. For a public release, `npm run publish-me` installs the tarball in a temporary project, compiles and runs the README quickstart, and publishes that same tarball to npm.
