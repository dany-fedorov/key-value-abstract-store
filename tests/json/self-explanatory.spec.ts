import {
  CommitOutcomeUnknownError,
  createAsyncMemoryJsonStore,
  createMemoryJsonStore,
  DynamoCommitError,
  FileCommitError,
  PostgresCommitError,
  openOrCreateFileJsonStore,
  asAsyncJsonStore,
  memoryJson,
  RootReplacementError,
  RootMutationError,
} from '../../src';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('new factories reject a blocking scalar by default while old factories still replace it', async () => {
  const store = createMemoryJsonStore({ seedIfMissing: { title: 'keep' } });
  expect(() => store.set(['title', 'text'], 'new')).toThrow(/scalar/i);
  expect(store.readSnapshot(['title'])).toBe('keep');
  const legacy = memoryJson({ initial: { title: 'old' } });
  legacy.set(['title', 'replacement'], true);
  expect(legacy.get(['title'])).toEqual({ replacement: true });
  const replacing = createAsyncMemoryJsonStore({
    seedIfMissing: { title: 'old' },
    whenScalarBlocksWrite: 'replace',
  });
  await replacing.set(['title', 'text'], 'new');
  expect(await replacing.readSnapshot(['title'])).toEqual({ text: 'new' });
});

test('describes failing absolute paths and invalid input locations without parsing messages', () => {
  const store = createMemoryJsonStore({
    seedIfMissing: { user: { items: [], title: 'keep' } },
  });
  const view = store.viewAt(['user']);
  expect(() => view.inspectNode(['items', '0'])).toThrow(
    expect.objectContaining({
      reason: 'container-mismatch',
      failingPath: ['user', 'items', '0'],
    }),
  );
  expect(() => view.set(['title', 'child'], true)).toThrow(
    expect.objectContaining({
      reason: 'blocked-by-scalar',
      failingPath: ['user', 'title'],
    }),
  );
  expect(() => view.set(['items'], { nested: [Number.NaN] })).toThrow(
    expect.objectContaining({
      inputPath: ['nested', 0],
    }),
  );
  expect(() => store.set([], {})).toThrow(RootReplacementError);
  expect(() => store.set([], {})).toThrow(RootMutationError);
});

test('adapts a scoped synchronous store, with readonly input and scoped tree paths', async () => {
  const settings = createMemoryJsonStore().viewAt(['settings']);
  const adapted = asAsyncJsonStore(settings);
  const initial = { theme: ['light', 'dark'] } as const;
  await adapted.set([], initial);
  expect(adapted.viewPath).toEqual(['settings']);
  expect(adapted.tree.viewPath).toEqual(['settings']);
  expect(await adapted.viewAt(['theme']).readSnapshot()).toEqual([
    'light',
    'dark',
  ]);
  expect(await adapted.tree.viewAt(['theme', 1]).inspectNode()).toEqual({
    kind: 'leaf',
    value: 'dark',
  });
});

test('the sync-to-async bridge captures a child-iteration path at the call site', async () => {
  const store = asAsyncJsonStore(
    createMemoryJsonStore({
      seedIfMissing: { first: { expected: true }, second: { wrong: true } },
    }),
  );
  const path = ['first'];
  const keys = store.childKeys(path);
  path[0] = 'second';
  const result: unknown[] = [];
  for await (const key of keys) result.push(key);
  expect(result).toEqual(['expected']);
});

test('reads a supplied memory seed once', () => {
  let reads = 0;
  const store = createMemoryJsonStore({
    get seedIfMissing() {
      return { sequence: ++reads };
    },
  });
  expect(store.readSnapshot()).toEqual({ sequence: 1 });
  expect(reads).toBe(1);
});

test('named factories reject legacy option names instead of changing their meaning silently', () => {
  const options = { initial: { title: 'keep' } };
  // @ts-expect-error Old initializer keys must not type-check on the named API.
  expect(() => createMemoryJsonStore(options)).toThrow(/seedIfMissing/);
});

test('uses an explicit live view and returns a generated child key', () => {
  const store = createMemoryJsonStore();
  const mutablePath = ['user'];
  const user = store.viewAt(mutablePath);
  mutablePath[0] = 'other';
  expect(user.viewPath).toEqual(['user']);
  expect(
    user.insertChildWithGeneratedKey(['drafts'], { title: 'First draft' }),
  ).toBe(0);
  expect(user.readSnapshot()).toEqual({ drafts: [{ title: 'First draft' }] });
  expect([...user.childKeys()]).toEqual(['drafts']);
  expect(user.inspectNode(['drafts'])).toMatchObject({ kind: 'branch' });
  store.set(['user'], { changed: true });
  expect(user.readSnapshot()).toEqual({ changed: true });
});

test('persistent open-or-create ignores the seed when opening an existing document', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kvas-open-'));
  try {
    const file = join(directory, 'root');
    await openOrCreateFileJsonStore(file, { seedIfMissing: { existing: 1 } });
    const store = await openOrCreateFileJsonStore(file, {
      get seedIfMissing(): never {
        throw new Error('seed should not be read');
      },
    });
    expect(await store.readSnapshot()).toEqual({ existing: 1 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([DynamoCommitError, FileCommitError, PostgresCommitError])(
  'unknown commits share a portable error type',
  (Failure) => {
    const cause = new Error('transport failure');
    const error = new Failure(cause);
    expect(error).toBeInstanceOf(CommitOutcomeUnknownError);
    expect(error.cause).toBe(cause);
  },
);
