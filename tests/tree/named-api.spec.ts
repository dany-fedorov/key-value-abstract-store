import { createMemoryTree, createSyncTreeFromDriver, leaf } from '../../src';
import type { SyncWritableTree } from '../../src';

test('the named memory factory guards blocking leaves and describes implicit branches', () => {
  const metadataPaths: Array<readonly string[]> = [];
  const tree: SyncWritableTree<string, string, 'folder'> = createMemoryTree({
    rootBranchMetadata: 'folder',
    metadataForImplicitBranch({ parentPath, childKey }) {
      metadataPaths.push([...parentPath, childKey]);
      return 'folder';
    },
  });
  tree.set(['folder', 'leaf'], leaf('keep'));
  const view = tree.viewAt(['folder']);
  expect(metadataPaths).toEqual([['folder', 'leaf']]);
  expect(() => view.set(['leaf', 'child'], leaf('new'))).toThrow(
    expect.objectContaining({
      reason: 'blocked-by-leaf',
      failingPath: ['folder', 'leaf'],
    }),
  );
  expect(view.inspectNode(['leaf'])).toEqual({ kind: 'leaf', value: 'keep' });
});

test('rejects a driver whose write capabilities are only partially supplied', () => {
  const driver = {
    inspect: () => ({ kind: 'missing' } as const),
    keys: () => [],
    set: undefined,
  };
  expect(() => createSyncTreeFromDriver(driver)).toThrow(/set and delete/);
});
