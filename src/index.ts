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
} from './tree/memory';
export type {
  MemoryTreeCreationOptions,
  MemoryTreeOptions,
} from './tree/memory';
export {
  createMemoryJsonStore,
  createAsyncMemoryJsonStore,
  memoryJson,
  memoryJsonAsync,
} from './json/memory';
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
} from './postgres/adapter';
export type { PostgresJsonStoreOptions } from './postgres/adapter';
export { installPostgresSchema } from './postgres/schema';
export { PostgresCommitError } from './postgres/session';
export type { PostgresClient, PostgresPool } from './postgres/session';
export { openOrCreateSqliteJsonStore, openSqliteJson } from './sqlite/adapter';
export type { SqliteDatabase, SqliteJsonStoreOptions } from './sqlite/adapter';
export { openOrCreateFileJsonStore, openFileJson } from './file/adapter';
export type { FileJsonOptions, FileJsonStoreOptions } from './file/adapter';
export {
  openDynamoJson,
  openOrCreateDynamoDbJsonStore,
} from './dynamo/adapter';
export {
  FileCommitError,
  FileLockTimeoutError,
  DynamoCommitError,
  DynamoWriteConflictError,
  DynamoWriteQueueFullError,
} from './json/backend-errors';
export type {
  DynamoJsonClient,
  DynamoJsonOptions,
  DynamoDbJsonStoreOptions,
} from './dynamo/adapter';
