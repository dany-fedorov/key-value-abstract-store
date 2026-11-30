import { branch, leaf, openOrCreatePostgresJsonStore } from '../../src';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();

test('PostgreSQL rejects inaccessible descendants on set and generated insertion', async () => {
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId: rootId(),
    limits: { maxBytes: 9 },
  });
  await store.set(['aaaa', '9'], 1);
  await store.set(['xxxxxx'], 0);

  await expect(store.set(['xxxxxx'], { éé: 1 })).rejects.toMatchObject({
    limit: 'maxBytes',
    maximum: 9,
  });
  expect(await store.readSnapshot(['xxxxxx'])).toBe(0);

  await expect(
    store.tree.push(['aaaa'], branch({ type: 'object' }, [['éé', leaf(1)]])),
  ).rejects.toMatchObject({ limit: 'maxBytes', maximum: 9 });
  expect(await store.push(['aaaa'], 2)).toBe('10');
  expect(await store.readSnapshot(['aaaa', '10'])).toBe(2);

  await expect(store.push(['zzzzzz'], { éé: 1 })).rejects.toMatchObject({
    limit: 'maxBytes',
    maximum: 9,
  });
  expect(await store.readSnapshot(['zzzzzz'])).toBeUndefined();
});

test('reopening leaves an existing PostgreSQL subtree readable under the original read rules', async () => {
  const documentId = rootId();
  const original = await openOrCreatePostgresJsonStore(pool, { documentId });
  await original.set(['xxxxxx'], { éé: 1 });

  const reopened = await openOrCreatePostgresJsonStore(pool, {
    documentId,
    limits: { maxBytes: 9 },
  });
  expect(await reopened.readSnapshot(['xxxxxx'])).toEqual({ éé: 1 });
  await reopened.set(['sibling'], true);
  expect(await reopened.readSnapshot(['sibling'])).toBe(true);
});
