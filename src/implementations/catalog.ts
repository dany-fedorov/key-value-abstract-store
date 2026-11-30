import { defineStorageAdapter } from '../storage-adapter';
import { createMemoryJsonStore } from './memory_js_map-per-branch';
import { openOrCreateFileJsonStore } from './file_node-fs_whole-tree-as-json-text';
import type { FileJsonStoreOptions } from './file_node-fs_whole-tree-as-json-text';
import { openOrCreateSqliteJsonStore } from './sqlite_node-sqlite_whole-tree-as-json-text';
import type {
  SqliteDatabase,
  SqliteJsonStoreOptions,
} from './sqlite_node-sqlite_whole-tree-as-json-text';
import { openOrCreateDynamoDbJsonStore } from './dynamodb_aws-sdk_whole-tree-as-json-text';
import type {
  DynamoJsonClient,
  DynamoDbJsonStoreOptions,
} from './dynamodb_aws-sdk_whole-tree-as-json-text';
import { openOrCreatePostgresJsonStore } from './postgres_pg_row-per-node';
import type { PostgresJsonStoreOptions } from './postgres_pg_row-per-node';
import type { PostgresPool } from './postgres/session';

import { openPostgresJsonbDocument } from './postgres_pg_document-in-jsonb-column';
import { openPostgresJsNodeRows } from './postgres_postgresjs_row-per-node';
import type { PostgresJsSql } from './postgres_postgresjs_row-per-node';
import { openPostgresMappedColumns } from './postgres_pg_paths-mapped-to-columns';
import type { PostgresMappedColumnsOptions } from './postgres_pg_paths-mapped-to-columns';

const memory = defineStorageAdapter({
  backend: 'memory',
  client: 'js',
  format: 'map-per-branch',
  open: createMemoryJsonStore,
});
const file = defineStorageAdapter({
  backend: 'file',
  client: 'node-fs',
  format: 'whole-tree-as-json-text',
  open: (options: FileJsonStoreOptions & { filePath: string }) =>
    openOrCreateFileJsonStore(options.filePath, options),
});
const sqlite = defineStorageAdapter({
  backend: 'sqlite',
  client: 'node-sqlite',
  format: 'whole-tree-as-json-text',
  open: (options: SqliteJsonStoreOptions & { database: SqliteDatabase }) =>
    openOrCreateSqliteJsonStore(options.database, options),
});
const dynamo = defineStorageAdapter({
  backend: 'dynamodb',
  client: 'aws-sdk',
  format: 'whole-tree-as-json-text',
  open: (options: DynamoDbJsonStoreOptions & { client: DynamoJsonClient }) =>
    openOrCreateDynamoDbJsonStore(options.client, options),
});
const postgres = defineStorageAdapter({
  backend: 'postgres',
  client: 'pg',
  format: 'row-per-node',
  open: (options: PostgresJsonStoreOptions & { pool: PostgresPool }) =>
    openOrCreatePostgresJsonStore(options.pool, options),
});

const jsonb = defineStorageAdapter({
  backend: 'postgres',
  client: 'pg',
  format: 'document-in-jsonb-column',
  open: (options: PostgresJsonStoreOptions & { pool: PostgresPool }) =>
    openPostgresJsonbDocument(options.pool, options),
});
const postgresjs = defineStorageAdapter({
  backend: 'postgres',
  client: 'postgresjs',
  format: 'row-per-node',
  open: (options: PostgresJsonStoreOptions & { sql: PostgresJsSql }) =>
    openPostgresJsNodeRows(options.sql, options),
});
const mapped = defineStorageAdapter({
  backend: 'postgres',
  client: 'pg',
  format: 'paths-mapped-to-columns',
  open: (options: PostgresMappedColumnsOptions & { pool: PostgresPool }) =>
    openPostgresMappedColumns(options.pool, options),
});

/** Built-in implementations, keyed by backend_client_format. */
export const storageAdapters = Object.freeze({
  [memory.id]: memory,
  [file.id]: file,
  [sqlite.id]: sqlite,
  [dynamo.id]: dynamo,
  [postgres.id]: postgres,
  [jsonb.id]: jsonb,
  [postgresjs.id]: postgresjs,
  [mapped.id]: mapped,
});
