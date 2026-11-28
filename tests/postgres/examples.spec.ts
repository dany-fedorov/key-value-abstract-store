import { editPreferences } from '../../examples/preferences';
import { memoryJsonAsync, openPostgresJson } from '../../src';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();

test('the preferences example produces the same document in memory and PostgreSQL', async () => {
  const store = await openPostgresJson(pool, rootId());
  const expected = await editPreferences(memoryJsonAsync());
  expect(await editPreferences(store)).toEqual(expected);
});
