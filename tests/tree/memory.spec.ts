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

test('a deep path can be written and removed without using the call stack', () => {
  const tree = memoryTree<string, number, 'dir'>({
    rootKind: 'dir',
    parentKind: () => 'dir',
  });
  const path = Array<string>(6000).fill('nested');
  tree.set(path, leaf(7));
  expect(tree.inspect(path)).toEqual({ kind: 'leaf', value: 7 });
  expect(tree.delete(path)).toBe(true);
  expect(tree.inspect(path)).toEqual({ kind: 'missing' });
});

test('an existing key iterable retains its keys through subsequent edits', () => {
  const tree = memoryTree<string, number, 'dir'>({
    rootKind: 'dir',
    parentKind: () => 'dir',
  });
  tree.set(['one'], leaf(1));
  tree.set(['two'], leaf(2));
  const keys = tree.keys([]);
  tree.delete(['one']);
  tree.set(['three'], leaf(3));
  expect([...keys]).toEqual(['one', 'two']);
  expect([...tree.keys([])]).toEqual(['two', 'three']);
});

test('old and new key iterators preserve membership across repeated changes', () => {
  const tree = memoryTree<string, number, 'dir'>({
    rootKind: 'dir',
    parentKind: () => 'dir',
  });
  tree.set(['first'], leaf(0));
  tree.set(['second'], leaf(1));
  const original = tree.childKeys();
  tree.delete(['first']);
  tree.set(['first'], leaf(2));
  const afterReinsert = tree.childKeys();
  for (let i = 0; i < 200; i++) {
    tree.childKeys();
    const key = 'temporary-' + i;
    tree.set([key], leaf(i));
    tree.delete([key]);
  }
  tree.set(['third'], leaf(3));
  expect([...original]).toEqual(['first', 'second']);
  expect([...afterReinsert]).toEqual(['second', 'first']);
  expect([...tree.childKeys()]).toEqual(['second', 'first', 'third']);
});
