/** Original low-level map and data-source interfaces. New generic code can use the tree interfaces. */
export * as core from './core';
/** Original in-memory data-source classes. New JSON code can use createMemoryJsonStore. */
export * as inMemoryJson from './implementations/in-memory-json';
export { branch, leaf } from './tree/types';
export type {
  Path,
  TreePath,
  Leaf,
  Branch,
  Input,
  TreeNodeInput,
  Inspection,
  NodeInspection,
  SyncReadTree,
  SyncTree,
  SyncAllocatingTree,
  SyncReadDriver,
  SyncWriteDriver,
  SyncAllocatingDriver,
  SyncReadableTree,
  SyncWritableTree,
  SyncTreeWithGeneratedKeys,
  SyncReadableTreeDriver,
  SyncWritableTreeDriver,
  SyncTreeDriverWithGeneratedKeys,
  AsyncReadTree,
  AsyncTree,
  AsyncAllocatingTree,
  AsyncReadDriver,
  AsyncWriteDriver,
  AsyncAllocatingDriver,
  AsyncReadableTree,
  AsyncWritableTree,
  AsyncTreeWithGeneratedKeys,
  AsyncReadableTreeDriver,
  AsyncWritableTreeDriver,
  AsyncTreeDriverWithGeneratedKeys,
} from './tree/types';
export {
  asyncTree,
  syncTree,
  createAsyncTreeFromDriver,
  createSyncTreeFromDriver,
} from './tree/scope';
export {
  CommitOutcomeUnknownError,
  TreePathError,
  RootMutationError,
  RootReplacementError,
  InvalidNodeError,
  StoreFormatError,
  DocumentMissingError,
  DocumentTooLargeError,
} from './tree/errors';
export type { TreePathErrorReason } from './tree/errors';
export { KvasError } from './core/kvas-errors';
export {
  createMemoryTree,
  createAsyncMemoryTree,
  memoryTree,
  memoryTreeAsync,
} from './implementations/memory_js_map-per-branch/tree';
export type {
  MemoryTreeCreationOptions,
  MemoryTreeOptions,
} from './implementations/memory_js_map-per-branch/tree';
export {
  createMemoryJsonStore,
  createAsyncMemoryJsonStore,
  memoryJson,
  memoryJsonAsync,
} from './implementations/memory_js_map-per-branch/json';
export type {
  SyncJsonStore,
  AsyncJsonStore,
  SyncJsonStoreView,
  AsyncJsonStoreView,
} from './json/store';
export { asAsyncJsonStore } from './json/store';
export { JsonStoreLimitError } from './json/limits';
export type { JsonStoreLimits } from './json/limits';
export type {
  JsonKey,
  JsonPath,
  JsonInput,
  JsonNode,
  JsonContainerInput,
  JsonBranch,
  JsonBranchMetadata,
  JsonArray,
  JsonObject,
  JsonOptions,
  JsonStoreOptions,
  JsonPrimitive,
  JsonValue,
} from './json/types';
export {
  openOrCreatePostgresJsonStore,
  openPostgresJson,
} from './implementations/postgres_pg_row-per-node';
export type { PostgresJsonStoreOptions } from './implementations/postgres_pg_row-per-node';
export { installPostgresSchema } from './implementations/postgres/schema';
export { PostgresCommitError } from './implementations/postgres/session';
export type {
  PostgresClient,
  PostgresPool,
} from './implementations/postgres/session';
export {
  openOrCreateSqliteJsonStore,
  openSqliteJson,
} from './implementations/sqlite_node-sqlite_whole-tree-as-json-text';
export type {
  SqliteDatabase,
  SqliteJsonStoreOptions,
} from './implementations/sqlite_node-sqlite_whole-tree-as-json-text';
export {
  openOrCreateFileJsonStore,
  openFileJson,
} from './implementations/file_node-fs_whole-tree-as-json-text';
export type {
  FileJsonOptions,
  FileJsonStoreOptions,
} from './implementations/file_node-fs_whole-tree-as-json-text';
export {
  openDynamoJson,
  openOrCreateDynamoDbJsonStore,
} from './implementations/dynamodb_aws-sdk_whole-tree-as-json-text';
export {
  FileCommitError,
  FileLockTimeoutError,
  DynamoCommitError,
  DynamoWriteConflictError,
  DynamoWriteQueueFullError,
} from './implementations/backend-errors';
export type {
  DynamoJsonClient,
  DynamoJsonOptions,
  DynamoDbJsonStoreOptions,
} from './implementations/dynamodb_aws-sdk_whole-tree-as-json-text';
export { defineStorageAdapter } from './storage-adapter';
export type { StorageAdapter } from './storage-adapter';
export { storageAdapters } from './implementations/catalog';
export {
  syncJsonView as createSyncJsonStoreFromDriver,
  asyncJsonView as createAsyncJsonStoreFromDriver,
} from './json/store';
export type { SyncJsonDriver, AsyncJsonDriver } from './json/store';
export {
  createJsonSnapshot,
  createSyncJsonStoreFromSnapshotStorage,
  createAsyncJsonStoreFromSnapshotStorage,
} from './implementations/whole-tree-as-json-text';
export type {
  SnapshotEdit,
  SnapshotChange,
  SyncJsonSnapshotStorage,
  AsyncJsonSnapshotStorage,
} from './implementations/whole-tree-as-json-text';
export {
  installPostgresJsonbSchema,
  openPostgresJsonbDocument,
} from './implementations/postgres_pg_document-in-jsonb-column';
export {
  openPostgresJsNodeRows,
  installPostgresJsSchema,
} from './implementations/postgres_postgresjs_row-per-node';
export type { PostgresJsSql } from './implementations/postgres_postgresjs_row-per-node';
export { openPostgresMappedColumns } from './implementations/postgres_pg_paths-mapped-to-columns';
export type {
  PostgresMappedScalar,
  PostgresColumnMapping,
  PostgresMappedColumnsOptions,
  PostgresColumnUpdate,
  PostgresMappedColumns,
} from './implementations/postgres_pg_paths-mapped-to-columns';
