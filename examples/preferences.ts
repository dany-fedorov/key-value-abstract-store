import type { AsyncJsonStore } from '../src';

export async function editPreferences(store: AsyncJsonStore) {
  const user = store.at(['users', 'ada']);
  await user.set(['preferences', 'theme'], 'dark');
  const key = await user.push(['drafts'], { title: 'First draft' });
  await user.set(['drafts', key, 'title'], 'Ready for review');
  return user.get([]);
}
