import { memoryStorageAdapter } from './memory_js_map-per-branch';
import { fileStorageAdapter } from './file_node-fs_whole-tree-as-json-text';
import { sqliteStorageAdapter } from './sqlite_node-sqlite_whole-tree-as-json-text';
import { dynamoStorageAdapter } from './dynamodb_aws-sdk_whole-tree-as-json-text';
import { postgresStorageAdapter } from './postgres_pg_row-per-node';
import { jsonbStorageAdapter } from './postgres_pg_document-in-jsonb-column';
import { postgresjsStorageAdapter } from './postgres_postgresjs_row-per-node';
import { mappedStorageAdapter } from './postgres_pg_paths-mapped-to-columns';

const adapters = [
  memoryStorageAdapter,
  fileStorageAdapter,
  sqliteStorageAdapter,
  dynamoStorageAdapter,
  postgresStorageAdapter,
  jsonbStorageAdapter,
  postgresjsStorageAdapter,
  mappedStorageAdapter,
] as const;

type BuiltInAdapter = typeof adapters[number];

/** Built-in implementations, keyed by backend_client_format. */
export const storageAdapters = Object.freeze(
  // The browser build omits Node-only adapter modules.
  Object.fromEntries(
    adapters.filter(Boolean).map((adapter) => [adapter.id, adapter]),
  ) as {
    [Adapter in BuiltInAdapter as Adapter['id']]: Adapter;
  },
);
