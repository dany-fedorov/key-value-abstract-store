import { readLogo } from '../examples/binary-tree';
import { editPreferences } from '../examples/preferences';
import {
  createAsyncTreeFromDriver,
  leaf,
  createAsyncMemoryJsonStore,
  createAsyncMemoryTree,
} from '../src';

test('the preferences example runs in memory', async () => {
  expect(await editPreferences(createAsyncMemoryJsonStore())).toEqual({
    preferences: { theme: 'dark' },
    drafts: [{ title: 'Ready for review' }],
  });
});

test('the binary example enumerates two children and requests just the logo', async () => {
  const tree = createAsyncMemoryTree<string, Uint8Array, 'directory'>({
    rootBranchMetadata: 'directory',
    metadataForImplicitBranch: () => 'directory',
  });
  await tree.set(['assets', 'logo'], leaf(Uint8Array.of(1, 2)));
  await tree.set(['assets', 'banner'], leaf(Uint8Array.of(3, 4)));
  const reads: Array<readonly string[]> = [];
  const reader = createAsyncTreeFromDriver({
    inspect(path) {
      reads.push(path);
      return tree.inspect(path);
    },
    keys: tree.keys,
  });
  const { names, logo } = await readLogo(reader);
  expect(names.sort()).toEqual(['banner', 'logo']);
  expect(logo).toEqual(Uint8Array.of(1, 2));
  expect(reads).toEqual([['assets', 'logo']]);
});
