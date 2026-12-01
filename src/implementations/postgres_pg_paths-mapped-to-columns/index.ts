import { defineStorageAdapter } from '../../storage-adapter';
import {
  DocumentMissingError,
  InvalidNodeError,
  StoreFormatError,
  TreePathError,
} from '../../tree/errors';
import { createAsyncTreeFromDriver } from '../../tree/scope';
import type {
  AsyncReadableTree,
  AsyncReadableTreeDriver,
  TreePath,
} from '../../tree/types';
import { transaction, WRITE_TRANSACTION } from '../postgres/session';
import type { PostgresPool } from '../postgres/session';

export type PostgresMappedScalar = string | number | boolean | null;

/** One existing SQL text, integer (int4), or boolean column at a literal object path. */
export interface PostgresColumnMapping {
  readonly path: TreePath<string>;
  readonly column: string;
  readonly type: 'text' | 'integer' | 'boolean';
}

export interface PostgresMappedColumnsOptions {
  readonly schema: string;
  readonly table: string;
  /** A unique row identifier, normally the primary key. */
  readonly keyColumn: string;
  readonly keyValue: string | number;
  /** Each path and each column may occur once. A leaf cannot be an ancestor. */
  readonly columns: readonly PostgresColumnMapping[];
}

export interface PostgresColumnUpdate {
  readonly path: TreePath<string>;
  readonly value: PostgresMappedScalar;
}

export interface PostgresMappedColumns {
  /** Live, readable object branches and scalar leaves for the selected row. */
  readonly tree: AsyncReadableTree<string, PostgresMappedScalar, 'object'>;
  /** Reads mapped leaves in the requested order from one row version. */
  readColumns(
    paths: readonly TreePath<string>[],
  ): Promise<PostgresMappedScalar[] | undefined>;
  /** Updates an existing mapped leaf. SQL constraints and triggers apply. */
  setColumn(path: TreePath<string>, value: PostgresMappedScalar): Promise<void>;
  /** Updates one or more distinct mapped leaves atomically in a single UPDATE. */
  setColumns(updates: readonly PostgresColumnUpdate[]): Promise<void>;
}

type Field = { sql: string; type: PostgresColumnMapping['type'] };
type MappingNode = { children: Map<string, MappingNode>; field?: Field };

// With the Unicode flag, this range matches isolated surrogates only.
function isSqlText(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\uD800-\uDFFF]/u.test(value);
}

function quoteIdentifier(name: string): string {
  if (!isSqlText(name) || !name.length || Buffer.byteLength(name) > 63) {
    throw new TypeError('A PostgreSQL identifier must fit in 1–63 UTF-8 bytes');
  }
  return '"' + name.replace(/"/g, '""') + '"';
}

function buildMapping(options: PostgresMappedColumnsOptions): MappingNode {
  const root: MappingNode = { children: new Map() };
  const usedColumns = new Set([options.keyColumn]);
  for (const { path, column, type } of options.columns) {
    if (!Array.isArray(path) || !path.length) {
      throw new TypeError(
        'A mapped path must be a nonempty array of string keys',
      );
    }
    if (usedColumns.has(column))
      throw new TypeError(
        'Mapped columns must be distinct from each other and the row key',
      );
    if (type !== 'text' && type !== 'integer' && type !== 'boolean') {
      throw new TypeError(
        'A mapped column type must be text, integer, or boolean',
      );
    }
    let node = root;
    for (const key of path) {
      if (typeof key !== 'string')
        throw new TypeError('A mapped path requires string keys');
      if (node.field) throw new TypeError('A mapped leaf cannot have children');
      let child = node.children.get(key);
      if (!child) {
        child = { children: new Map() };
        node.children.set(key, child);
      }
      node = child;
    }
    if (node.field || node.children.size)
      throw new TypeError('Mapped paths must be distinct and cannot overlap');
    node.field = { sql: quoteIdentifier(column), type };
    usedColumns.add(column);
  }
  return root;
}

function matchesType(
  value: unknown,
  type: Field['type'],
): value is PostgresMappedScalar {
  if (value === null) return true;
  switch (type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'text':
      return isSqlText(value);
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= -2_147_483_648 &&
        value <= 2_147_483_647
      );
  }
}

function storedValue(value: unknown, field: Field): PostgresMappedScalar {
  if (!matchesType(value, field.type))
    throw new StoreFormatError(
      'The SQL value does not match the configured column type ' + field.type,
    );
  return value;
}

/**
 * Projects one row from a caller-owned table. Opening validates the mapping
 * locally. Each read observes the current row. A missing row or unmapped path
 * inspects as missing. SQL NULL is a present leaf, including in key enumeration.
 * Branches are implied by the configured paths. Writes require a matching row
 * and support only the listed scalar columns. The caller retains the pool.
 */
export function openPostgresMappedColumns(
  pool: PostgresPool,
  options: PostgresMappedColumnsOptions,
): PostgresMappedColumns {
  const table =
    quoteIdentifier(options.schema) + '.' + quoteIdentifier(options.table);
  const selector = quoteIdentifier(options.keyColumn) + ' = $1';
  const { keyValue } = options;
  if (!isSqlText(keyValue) && !Number.isSafeInteger(keyValue)) {
    throw new TypeError('A row key must be PostgreSQL text or a safe integer');
  }
  const root = buildMapping(options);

  function lookup(path: TreePath<string>): MappingNode | undefined {
    let node: MappingNode | undefined = root;
    for (const key of path) {
      node = node.children.get(key);
      if (!node) return undefined;
    }
    return node;
  }

  async function readRow(
    fields: readonly Field[] = [],
  ): Promise<Record<string, unknown> | undefined> {
    const projection =
      fields.map((field, index) => field.sql + ' AS v' + index).join(', ') ||
      '1';
    const client = await pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT ${projection} FROM ${table} WHERE ${selector} LIMIT 2`,
        [keyValue],
      );
      if (rows.length > 1)
        throw new StoreFormatError('The mapped row key matched multiple rows');
      return rows[0];
    } finally {
      client.release();
    }
  }

  const driver: AsyncReadableTreeDriver<
    string,
    PostgresMappedScalar,
    'object'
  > = {
    async inspect(path) {
      const node = lookup(path);
      if (!node) return { kind: 'missing' };
      const row = await readRow(node.field ? [node.field] : []);
      if (!row) return { kind: 'missing' };
      if (!node.field) return { kind: 'branch', branchKind: 'object' };
      return { kind: 'leaf', value: storedValue(row['v0'], node.field) };
    },
    async *keys(path) {
      const node = lookup(path);
      if (!node || !(await readRow())) return;
      if (node.field)
        throw new TreePathError(
          path,
          'Cannot enumerate a leaf',
          'not-a-branch',
        );
      yield* node.children.keys();
    },
  };

  async function setColumns(
    updates: readonly PostgresColumnUpdate[],
  ): Promise<void> {
    if (!updates.length)
      throw new TypeError('Provide at least one mapped column update');
    const edits = new Map<Field, PostgresMappedScalar>();
    for (const { path, value } of updates) {
      const field = lookup(path)?.field;
      if (!field)
        throw new TreePathError(
          path,
          'Only mapped scalar columns can be updated',
        );
      if (edits.has(field))
        throw new TypeError('A column may only appear once per update');
      if (!matchesType(value, field.type))
        throw new InvalidNodeError(
          'Invalid value for a mapped ' + field.type + ' column',
          path,
        );
      edits.set(field, value);
    }
    const fields = [...edits.keys()];
    const assignments = fields.map((field, i) => field.sql + ' = $' + (i + 2));
    const returning = fields.map(({ sql, type }, i) => {
      // PostgreSQL already guarantees a native text value is representable.
      // Retain the previous client-side validation for other storage types.
      const returned =
        type === 'text'
          ? `CASE WHEN pg_typeof(${sql}) = 'pg_catalog.text'::regtype THEN NULL ELSE ${sql} END`
          : sql;
      return returned + ' AS v' + i;
    });
    await transaction(
      pool,
      WRITE_TRANSACTION,
      async (client) => {
        const { rows } = await client.query(
          `WITH updated AS (
            UPDATE ${table} SET ${assignments.join(', ')} WHERE ${selector}
            RETURNING ${returning.join(', ')}
          ) SELECT * FROM updated LIMIT 2`,
          [keyValue, ...edits.values()],
        );
        const row = rows[0];
        if (!row) throw new DocumentMissingError('No mapped row was updated');
        if (rows.length > 1)
          throw new StoreFormatError(
            'The mapped row key matched multiple rows',
          );
        // PostgreSQL can accept a value via implicit coercion even when the
        // mapping is wrong. Check the stored representation before committing.
        fields.forEach((field, i) => storedValue(row['v' + i], field));
      },
      true,
    );
  }

  return {
    tree: createAsyncTreeFromDriver(driver),
    async readColumns(paths) {
      const fields = paths.map((path) => {
        const field = lookup(path)?.field;
        if (!field)
          throw new TreePathError(
            path,
            'Only mapped scalar columns can be read',
          );
        return field;
      });
      const row = await readRow(fields);
      return (
        row &&
        fields.map((field, index) => storedValue(row['v' + index], field))
      );
    },
    setColumn: (path, value) => setColumns([{ path, value }]),
    setColumns,
  };
}

export const mappedStorageAdapter = defineStorageAdapter({
  backend: 'postgres',
  client: 'pg',
  format: 'paths-mapped-to-columns',
  open: (options: PostgresMappedColumnsOptions & { pool: PostgresPool }) =>
    openPostgresMappedColumns(options.pool, options),
});
