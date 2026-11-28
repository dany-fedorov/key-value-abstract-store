import {
  branch,
  InvalidNodeError,
  leaf,
  memoryTree,
  RootMutationError,
  TreePathError,
} from '../../src';

test('a scoped view follows deletion and recreation and stores undefined leaves', () => {
  const tree = memoryTree<string | symbol, undefined, 'dir'>({
    rootKind: 'dir',
    parentKind: () => 'dir',
  });
  const key = Symbol('child');
  const view = tree.at(['parent']);
  view.set([key], leaf(undefined));
  expect(view.inspect([key])).toEqual({ kind: 'leaf', value: undefined });
  expect([...view.keys([])]).toEqual([key]);
  expect(view.delete([])).toBe(true);
  expect(view.delete([])).toBe(false);
  expect(view.inspect([key])).toEqual({ kind: 'missing' });
  view.set([], branch('dir', []));
  expect(view.inspect([])).toEqual({ kind: 'branch', branchKind: 'dir' });
  expect([...view.keys([])]).toEqual([]);
});

test('invalid subtree replacement leaves the tree intact', () => {
  const tree = memoryTree<string, number, 'dir'>({
    rootKind: 'dir',
    parentKind: () => 'dir',
  });
  tree.set(['keep'], leaf(7));
  expect(() =>
    tree.set(
      ['keep'],
      branch('dir', [
        ['x', leaf(1)],
        ['x', leaf(2)],
      ]),
    ),
  ).toThrow(InvalidNodeError);
  expect(tree.inspect(['keep'])).toEqual({ kind: 'leaf', value: 7 });
  expect(() => tree.set([], branch('dir', []))).toThrow(RootMutationError);
  expect(tree.delete([])).toBe(false);
  expect(() => tree.keys(['keep'])).toThrow(TreePathError);
});
