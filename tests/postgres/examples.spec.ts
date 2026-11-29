import { editPreferences } from '../../examples/preferences';
import {
  createAsyncMemoryJsonStore,
  openOrCreatePostgresJsonStore,
} from '../../src';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();

test('the preferences example produces the same document in memory and PostgreSQL', async () => {
  const store = await openOrCreatePostgresJsonStore(pool, {
    documentId: rootId(),
  });
  const expected = await editPreferences(createAsyncMemoryJsonStore());
  expect(await editPreferences(store)).toEqual(expected);
});
