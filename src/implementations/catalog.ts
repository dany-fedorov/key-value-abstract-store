import { defineStorageAdapter } from '../storage-adapter';
import { createMemoryJsonStore } from './memory/json';
import { openOrCreateFileJsonStore } from './file/adapter';
import type { FileJsonStoreOptions } from './file/adapter';
import { openOrCreateSqliteJsonStore } from './sqlite/adapter';
import type { SqliteDatabase, SqliteJsonStoreOptions } from './sqlite/adapter';
import { openOrCreateDynamoDbJsonStore } from './dynamo/adapter';
import type {
  DynamoJsonClient,
  DynamoDbJsonStoreOptions,
} from './dynamo/adapter';
import { openOrCreatePostgresJsonStore } from './postgres/adapter';
import type { PostgresJsonStoreOptions } from './postgres/adapter';
import type { PostgresPool } from './postgres/session';

import { openPostgresJsonbDocument } from './postgres/jsonb-document';
import { openPostgresJsNodeRows } from './postgres/postgresjs';
import type { PostgresJsSql } from './postgres/postgresjs';
import { openPostgresMappedColumns } from './postgres/mapped-columns';
import type { PostgresMappedColumnsOptions } from './postgres/mapped-columns';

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
