import {
  leaf,
  openOrCreatePostgresJsonStore,
  openPostgresJson,
} from '../../src';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();

test('raw tree writes and sparse deletes persist across opens', async () => {
  const id = rootId();
  const store = await openPostgresJson(pool, id);
  await store.tree.set(['q', 3], leaf(null));
  expect(await store.delete(['q', 3])).toBe(true);
  const again = await openPostgresJson(pool, id);
  expect(await again.get(['q'])).toStrictEqual(new Array(4));
  expect(await again.push(['q'], 'saved')).toBe(4);
  expect(await store.get(['q', 4])).toBe('saved');
});

test('a seed with an index accessor retains consistent array length', async () => {
  const id = rootId();
  const initial = [1];
  Object.defineProperty(initial, 0, {
    configurable: true,
    get() {
      initial.length = 0;
      return 1;
    },
  });
  const store = await openPostgresJson(pool, id, { initial });
  expect(await store.get([])).toEqual([1]);
  expect(await store.push([], 2)).toBe(1);
  expect(await store.get([])).toEqual([1, 2]);
});

test('an existing root ignores the unused seed', async () => {
  const id = rootId();
  await openPostgresJson(pool, id, { initial: { kept: true } });
  const options = {
    get initial(): never {
      throw new Error('must only read the seed for a new root');
    },
  };
  const store = await openPostgresJson(pool, id, options);
  expect(await store.get([])).toEqual({ kept: true });
});

test('overwriting a PostgreSQL leaf keeps its node ID', async () => {
  const documentId = rootId();
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId,
    seedIfMissing: { flag: true },
  });
  const readLeaf = async () =>
    (
      await pool.query(
        "SELECT id::text, payload FROM kvas.nodes WHERE root_id = $1 AND tag = 'leaf'",
        [JSON.stringify(documentId)],
      )
    ).rows[0];
  const previous = await readLeaf();
  await store.set(['flag'], false);
  expect(await readLeaf()).toEqual({ id: previous?.['id'], payload: 'false' });
  expect(await store.readSnapshot(['flag'])).toBe(false);
});
