import { leaf, openPostgresJson } from '../../src';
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
