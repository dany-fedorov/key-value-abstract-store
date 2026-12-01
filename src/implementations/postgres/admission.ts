import { KvasError } from '../../core/kvas-errors';
import type { PostgresRowDatabase } from './session';

export interface PostgresOperationOptions {
  /** Maximum writes waiting behind an active write per pool and document. Defaults to 128. */
  maxQueuedWrites?: number | undefined;
  /** Maximum local write queue wait in milliseconds. Defaults to 5000. */
  writeQueueTimeoutMs?: number | undefined;
  /** Maximum database lock wait per statement in milliseconds. Defaults to 5000. */
  lockTimeoutMs?: number | undefined;
  /** Maximum execution time per database statement in milliseconds. Defaults to 30000. */
  statementTimeoutMs?: number | undefined;
  /** Use connection-local prepared statements for fixed KVAS queries. */
  prepareStatements?: boolean | undefined;
}

const defaultNumericSettings = {
  maxQueuedWrites: 128,
  writeQueueTimeoutMs: 5000,
  lockTimeoutMs: 5000,
  statementTimeoutMs: 30000,
};
export type PostgresSettings = Readonly<
  typeof defaultNumericSettings & { prepareStatements: boolean }
>;
export const defaultPostgresSettings: PostgresSettings = Object.freeze({
  ...defaultNumericSettings,
  prepareStatements: false,
});

export function postgresSettings(
  options?: PostgresOperationOptions,
): PostgresSettings {
  const config = { ...defaultNumericSettings };
  for (const key of Object.keys(config) as (keyof typeof config)[]) {
    const value = options?.[key];
    if (value === undefined) continue;
    if (
      !Number.isSafeInteger(value) ||
      value < (key === 'maxQueuedWrites' ? 0 : 1) ||
      value > 2147483647
    )
      throw new RangeError('Invalid PostgreSQL option ' + key);
    config[key] = value;
  }
  const prepareStatements = options?.prepareStatements ?? false;
  if (typeof prepareStatements !== 'boolean')
    throw new TypeError('prepareStatements must be a boolean');
  return { ...config, prepareStatements };
}

const queues = new WeakMap<PostgresRowDatabase, Map<string, Set<() => void>>>();

export function checkDocumentWriteCapacity(
  pool: PostgresRowDatabase,
  id: string,
  settings: PostgresSettings,
): void {
  checkQueueCapacity(queues.get(pool)?.get(id), settings);
}

function checkQueueCapacity(
  queue: Set<() => void> | undefined,
  settings: PostgresSettings,
) {
  if (queue && queue.size >= settings.maxQueuedWrites)
    throw new KvasError('PostgreSQL document write queue is full');
}

export async function withDocumentAdmission<T>(
  pool: PostgresRowDatabase,
  id: string,
  settings: PostgresSettings,
  operation: () => Promise<T>,
): Promise<T> {
  let documents = queues.get(pool);
  if (!documents) {
    documents = new Map();
    queues.set(pool, documents);
  }
  let queue = documents.get(id);
  if (queue) {
    const waiting = queue;
    checkQueueCapacity(waiting, settings);
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        waiting.delete(start);
        reject(
          new KvasError(
            'Timed out waiting for PostgreSQL document write admission',
          ),
        );
      }, settings.writeQueueTimeoutMs);
      waiting.add(start);
    });
  } else {
    queue = new Set();
    documents.set(id, queue);
  }
  try {
    return await operation();
  } finally {
    const next = queue.values().next();
    if (next.done) documents.delete(id);
    else {
      queue.delete(next.value);
      next.value();
    }
  }
}
