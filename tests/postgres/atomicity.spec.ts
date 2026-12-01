import { Pool } from 'pg';
import {
  openOrCreatePostgresJsonStore,
  openPostgresJson,
  PostgresCommitError,
} from '../../src';
import type { PostgresClient, PostgresPool } from '../../src';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();

function signal() {
  let fire!: () => void;
  const promise = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { fire, promise };
}

async function within<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Timed out waiting for database coordination')),
          1500,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function intercept(
  hook: (
    sql: string,
    run: () => ReturnType<PostgresClient['query']>,
  ) => ReturnType<PostgresClient['query']>,
): PostgresPool {
  return {
    async connect() {
      const client = await pool.connect();
      return {
        query: (sql, args) => hook(sql, () => client.query(sql, args)),
        release: client.release.bind(client),
      };
    },
  };
}

test('contending sibling writes and pushes are serialized within a root', async () => {
  const id = rootId();
  const arrivals: Array<ReturnType<typeof signal>> = [];
  const watched = intercept((sql, run) => {
    if (sql.includes('FOR UPDATE')) arrivals.shift()?.fire();
    return run();
  });
  const left = await openPostgresJson(watched, id);
  const right = await openPostgresJson(watched, id);
  const elsewhere = await openPostgresJson(pool, rootId());

  async function race<T>(first: () => Promise<T>, second: () => Promise<T>) {
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT root_id FROM kvas.roots WHERE root_id = $1 FOR UPDATE',
        [JSON.stringify(id)],
      );
      const started = [signal()];
      arrivals.push(...started);
      const pending = Promise.all([first(), second()]);
      void pending.catch(() => undefined);
      await within(Promise.all(started.map(({ promise }) => promise)));
      await within(elsewhere.set(['free'], true));
      await blocker.query('COMMIT');
      return await within(pending);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  }

  await race(
    () => left.set(['missing', 'a'], 1),
    () => right.set(['missing', 'b'], 2),
  );
  expect(await left.get(['missing'])).toEqual({ a: 1, b: 2 });

  await left.set(['object'], {});
  for (const [key, initialKeys] of [
    ['array', [0, 1]],
    ['object', ['0', '1']],
  ] as const) {
    const keys = await race(
      () => left.push([key], 'left'),
      () => right.push([key], 'right'),
    );
    expect(new Set(keys)).toEqual(new Set<string | number>(initialKeys));
    expect(await right.get([key, keys[0]!])).toBe('left');
    expect(await right.get([key, keys[1]!])).toBe('right');
  }

  await race(
    () => left.set(['missing'], { replaced: true }),
    () => right.set(['missing', 'added'], true),
  );
  const final = await left.get(['missing']);
  expect([{ replaced: true }, { replaced: true, added: true }]).toContainEqual(
    final,
  );
});

test('a SQL failure after parent insertion rolls back the whole write', async () => {
  const id = rootId();
  const working = await openPostgresJson(pool, id, { initial: { keep: true } });
  let inserts = 0;
  const broken = await openPostgresJson(
    {
      async connect() {
        const client = await pool.connect();
        return {
          query(sql, args) {
            if (sql.includes('INSERT INTO kvas.nodes') && ++inserts === 2) {
              return client.query('SELECT 1 / 0');
            }
            return client.query(sql, args);
          },
          release: client.release.bind(client),
        };
      },
    },
    id,
  );
  await expect(broken.set(['new', 'child'], 1)).rejects.toMatchObject({
    code: '22012',
  });
  expect(await working.get([])).toEqual({ keep: true });
  await working.set(['new', 'child'], 2);
  expect(await working.get(['new', 'child'])).toBe(2);
});

test('a connection failure at commit surfaces an unknown outcome with no retry', async () => {
  const id = rootId();
  const store = await openPostgresJson(pool, id);
  let simulated = false;
  const unreliable = await openPostgresJson(
    intercept(async (sql, run) => {
      const result = await run();
      if (simulated && sql === 'COMMIT') throw new Error('response lost');
      return result;
    }),
    id,
  );
  simulated = true;
  await expect(unreliable.push(['items'], 4)).rejects.toBeInstanceOf(
    PostgresCommitError,
  );
  expect(await store.get(['items'])).toEqual([4]);
});

test('subtree reads keep the snapshot established before a concurrent replacement', async () => {
  const id = rootId();
  const store = await openPostgresJson(pool, id, {
    initial: { data: { a: 1, b: 2 } },
  });
  const ready = signal();
  const proceed = signal();
  const reader = await openPostgresJson(
    intercept(async (sql, run) => {
      if (sql.includes('WITH RECURSIVE subtree')) {
        ready.fire();
        await within(proceed.promise);
      }
      return run();
    }),
    id,
  );
  const oldRead = reader.get(['data']);
  void oldRead.catch(() => undefined);
  try {
    await within(ready.promise);
    await store.set(['data'], { a: 3, b: 4 });
  } finally {
    proceed.fire();
  }
  expect(await oldRead).toEqual({ a: 1, b: 2 });
  expect(await store.get(['data'])).toEqual({ a: 3, b: 4 });
});

test('competing open calls converge on one complete initial document', async () => {
  const id = rootId();
  const inserted = signal();
  const release = signal();
  const competing = signal();
  const first = openPostgresJson(
    intercept(async (sql, run) => {
      const result = await run();
      if (sql.startsWith('INSERT INTO kvas.roots')) {
        inserted.fire();
        await within(release.promise);
      }
      return result;
    }),
    id,
    { initial: { winner: [1, 2] } },
  );
  void first.catch(() => undefined);
  try {
    await within(inserted.promise);
    const second = openPostgresJson(
      intercept((sql, run) => {
        if (sql.startsWith('INSERT INTO kvas.roots')) competing.fire();
        return run();
      }),
      id,
      { initial: { loser: true } },
    );
    void second.catch(() => undefined);
    await within(competing.promise);
    release.fire();
    const results = await within(Promise.all([first, second]));
    for (const store of results)
      expect(await store.get([])).toEqual({ winner: [1, 2] });
    const { rows } = await pool.query(
      'SELECT count(*)::int AS roots FROM kvas.nodes WHERE root_id = $1 AND parent_id IS NULL',
      [JSON.stringify(id)],
    );
    expect(rows[0]).toEqual({ roots: 1 });
  } finally {
    release.fire();
  }
});

test('an existing document can reopen while its write queue is full', async () => {
  const documentId = rootId();
  const settings = { documentId, maxQueuedWrites: 0 };
  const store = await openOrCreatePostgresJsonStore(pool, settings);
  const blocker = await pool.connect();
  let pending: Promise<void> | undefined;
  try {
    await blocker.query('BEGIN');
    await blocker.query(
      'SELECT 1 FROM kvas.roots WHERE root_id = $1 FOR UPDATE',
      [JSON.stringify(documentId)],
    );
    pending = store.set(['value'], true);
    void pending.catch(() => undefined);
    const reopened = await within(
      openOrCreatePostgresJsonStore(pool, settings),
    );
    expect(await reopened.readSnapshot()).toEqual({});
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await pending;
  }
  expect(await store.readSnapshot()).toEqual({ value: true });
});

test('opt-in preparation reuses a fixed query on the same pg connection', async () => {
  const dedicated = new Pool({
    connectionString: pool.options.connectionString,
    max: 1,
  });
  try {
    const store = await openOrCreatePostgresJsonStore(dedicated, {
      documentId: rootId(),
      prepareStatements: true,
      seedIfMissing: { value: true },
    });
    expect(await store.readSnapshot(['value'])).toBe(true);
    expect(await store.readSnapshot(['value'])).toBe(true);
    const prepared = await dedicated.query(
      "SELECT count(*)::int AS count FROM pg_prepared_statements WHERE statement LIKE 'WITH RECURSIVE path_walk%'",
    );
    expect(prepared.rows).toEqual([{ count: 1 }]);
  } finally {
    await dedicated.end();
  }
});
