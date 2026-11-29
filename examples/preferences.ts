import type { AsyncJsonStoreView } from '../src';

export async function editPreferences(store: AsyncJsonStoreView) {
  const user = store.viewAt(['users', 'ada']);
  await user.set(['preferences', 'theme'], 'dark');
  const draftKey = await user.insertChildWithGeneratedKey(['drafts'], {
    title: 'First draft',
  });
  await user.set(['drafts', draftKey, 'title'], 'Ready for review');
  return user.readSnapshot();
}
