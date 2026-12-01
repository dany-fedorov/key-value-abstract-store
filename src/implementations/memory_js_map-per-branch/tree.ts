import { createAllocationIndex } from './allocation-index';
import { createKeyHistory } from './key-history';
import {
  InvalidNodeError,
  RootReplacementError,
  TreePathError,
} from '../../tree/errors';
import { asyncTree, syncTree } from '../../tree/scope';
import type {
  AsyncWritableTree,
  Input,
  Inspection,
  Path,
  SyncWritableTree,
  TreePath,
} from '../../tree/types';

/** @deprecated Use MemoryTreeCreationOptions with the named memory factories. */
export interface MemoryTreeOptions<K, B> {
  rootKind: B;
  parentKind(path: Path<K>, nextKey: K): B;
}

/** Controls the metadata and blocking-leaf behavior of a generic memory tree. */
export interface MemoryTreeCreationOptions<Key, BranchMetadata> {
  /** Metadata on the empty root of the memory tree. */
  rootBranchMetadata: BranchMetadata;
  /** Metadata for an implicit branch at an absolute parent path. */
  metadataForImplicitBranch(context: {
    branchPath: TreePath<Key>;
    childKey: Key;
  }): BranchMetadata;
  /** Defaults to rejecting a write that would replace a blocking leaf. */
  whenLeafBlocksWrite?: 'reject' | 'replace' | undefined;
}

interface MemoryPolicy<K, L, B> extends MemoryTreeOptions<K, B> {
  validatePath?(path: Path<K>): void;
  measureKey?(key: K): number;
  validateKey?(kind: B, key: K, path: Path<K>, failingLength: number): void;
  /** Key-only policies can skip materializing an implicit parent path. */
  parentKindUsesPath?: false;
  normalizeInput?(node: Input<K, L, B>, path?: Path<K>): Input<K, L, B>;
  onInsert?(kind: B, key: K): B;
  onBlocked?(path: Path<K>): void;
  selectAllocationKey?(maximum: K | null, candidate: K): K | null;
  allocate?(kind: B | undefined, maximum: K | null, path: Path<K>): K;
}

type BranchNode<K, L, B> = {
  kind: 'branch';
  branchKind: B;
  children: Map<K, Node<K, L, B>>;
  /** Undefined after deleting the maximum. Null means no key participates. */
  maximumAllocationKey: K | null | undefined;
  allocationIndex?: ReturnType<typeof createAllocationIndex<K>>;
  activeKeyIterators?: number;
  keyHistory?: ReturnType<typeof createKeyHistory<K>>;
  keyBytes: number;
};

type Node<K, L, B> = { kind: 'leaf'; value: L } | BranchNode<K, L, B>;

export function createMemoryDriver<K, L, B>(
  policy: MemoryPolicy<K, L, B>,
  initial?: Input<K, L, B>,
) {
  const empty = (branchKind: B): BranchNode<K, L, B> => ({
    kind: 'branch',
    branchKind,
    children: new Map(),
    maximumAllocationKey: null,
    keyBytes: 0,
  });
  const selectAllocationKey = policy.selectAllocationKey;

  function build(
    input: Input<K, L, B>,
    ancestors = new Set<Input<K, L, B>>(),
  ): Node<K, L, B> {
    if (input.kind === 'leaf') return { kind: 'leaf', value: input.value };
    if (ancestors.has(input))
      throw new InvalidNodeError('A branch cannot contain itself');
    ancestors.add(input);
    const node = empty(input.branchKind);
    for (const [key, child] of input.entries) {
      if (node.children.has(key))
        throw new InvalidNodeError('Duplicate branch key');
      node.children.set(key, build(child, ancestors));
      node.keyBytes += policy.measureKey?.(key) ?? 0;
      if (selectAllocationKey) {
        node.maximumAllocationKey = selectAllocationKey(
          node.maximumAllocationKey ?? null,
          key,
        );
      }
    }
    ancestors.delete(input);
    return node;
  }

  type Visit = (
    node: Exclude<Inspection<L, B>, { kind: 'missing' }>,
    depth: number,
    key?: K,
  ) => void;

  function toInput(
    node: Node<K, L, B>,
    visit?: Visit,
    depth = 0,
    key?: K,
  ): Input<K, L, B> {
    visit?.(node, depth, key);
    if (node.kind === 'leaf') return { kind: 'leaf', value: node.value };
    return {
      kind: 'branch',
      branchKind: node.branchKind,
      entries: Array.from(node.children, ([key, child]) => [
        key,
        toInput(child, visit, depth + 1, key),
      ]),
    };
  }

  function prepare(input: Input<K, L, B>, path?: Path<K>): Node<K, L, B> {
    return build(
      policy.normalizeInput ? policy.normalizeInput(input, path) : input,
    );
  }

  let root = initial ? prepare(initial) : empty(policy.rootKind);

  function find(path: Path<K>): Node<K, L, B> | undefined {
    let node: Node<K, L, B> | undefined = root;
    for (const [index, key] of path.entries()) {
      if (node?.kind !== 'branch') {
        policy.validatePath?.(path);
        return undefined;
      }
      policy.validateKey?.(node.branchKind, key, path, index + 1);
      node = node.children.get(key);
    }
    return node;
  }

  function replace(path: Path<K>, node: Node<K, L, B> | undefined) {
    const edits: {
      parent: BranchNode<K, L, B>;
      key: K;
      branchKind: B;
      changesMembership: boolean;
      keyBytesDelta: number;
      maximumAllocationKey: K | null | undefined;
    }[] = [];
    let current: Node<K, L, B> | undefined = root;
    for (const [depth, key] of path.entries()) {
      if (current?.kind === 'leaf') policy.onBlocked?.(path.slice(0, depth));
      const parent: BranchNode<K, L, B> =
        current?.kind === 'branch'
          ? current
          : empty(
              policy.parentKind(
                policy.parentKindUsesPath === false
                  ? path
                  : path.slice(0, depth),
                key,
              ),
            );
      policy.validateKey?.(parent.branchKind, key, path, depth + 1);
      current = parent.children.get(key);
      const keepsChild = node !== undefined || depth < path.length - 1;
      const changesMembership = (current !== undefined) !== keepsChild;
      edits.push({
        parent,
        key,
        branchKind: parent.branchKind,
        changesMembership,
        keyBytesDelta: changesMembership
          ? (keepsChild ? 1 : -1) * (policy.measureKey?.(key) ?? 0)
          : 0,
        maximumAllocationKey: parent.maximumAllocationKey,
      });
    }

    // Finish policy checks before changing any reachable branch.
    if (policy.onInsert || selectAllocationKey) {
      for (let index = edits.length - 1; index >= 0; index--) {
        const edit = edits[index]!;
        const addsOrKeepsChild = node !== undefined || index < edits.length - 1;
        if (addsOrKeepsChild && policy.onInsert) {
          edit.branchKind = policy.onInsert(edit.branchKind, edit.key);
        }
        if (
          selectAllocationKey &&
          edit.changesMembership &&
          edit.maximumAllocationKey !== undefined
        ) {
          if (addsOrKeepsChild) {
            edit.maximumAllocationKey = selectAllocationKey(
              edit.maximumAllocationKey,
              edit.key,
            );
          } else if (edit.maximumAllocationKey === edit.key) {
            edit.maximumAllocationKey = undefined;
          }
        }
      }
    }
    edits.reverse();
    let child = node;
    for (const {
      parent,
      key,
      branchKind,
      changesMembership,
      keyBytesDelta,
      maximumAllocationKey,
    } of edits) {
      if (changesMembership && parent.activeKeyIterators) {
        // Existing iterators keep their map; subsequent iterators use the history.
        parent.keyHistory = createKeyHistory(parent.children.keys());
        parent.children = new Map(parent.children);
        delete parent.activeKeyIterators;
      }
      if (child === undefined) parent.children.delete(key);
      else parent.children.set(key, child);
      if (changesMembership && parent.keyHistory) {
        if (child === undefined) parent.keyHistory.remove(key);
        else parent.keyHistory.add(key);
        if (parent.keyHistory.needsCompaction())
          parent.keyHistory = createKeyHistory(parent.children.keys());
      }
      if (changesMembership && parent.allocationIndex) {
        if (child === undefined) parent.allocationIndex.remove(key);
        else parent.allocationIndex.add(key);
      }
      parent.keyBytes += keyBytesDelta;
      parent.branchKind = branchKind;
      parent.maximumAllocationKey = maximumAllocationKey;
      child = parent;
    }
    if (child === undefined) throw new RootReplacementError();
    root = child;
  }

  function maximumAllocationKey(parent: BranchNode<K, L, B> | undefined) {
    if (!parent || !selectAllocationKey) return null;
    if (parent.allocationIndex) return parent.allocationIndex.maximum();
    if (parent.maximumAllocationKey !== undefined)
      return parent.maximumAllocationKey;
    // Pay for an index only when a branch's maximum has been removed.
    parent.allocationIndex = createAllocationIndex(
      parent.children.keys(),
      selectAllocationKey,
    );
    return parent.allocationIndex.maximum();
  }

  function iterateKeys(branch: BranchNode<K, L, B>): IterableIterator<K> {
    if (branch.keyHistory) return branch.keyHistory.keys();
    const children = branch.children;
    const keys = children.keys();
    branch.activeKeyIterators = (branch.activeKeyIterators ?? 0) + 1;
    let closed = false;

    function close(): IteratorResult<K> {
      if (!closed && branch.children === children && branch.activeKeyIterators)
        branch.activeKeyIterators--;
      closed = true;
      return { done: true, value: undefined };
    }

    return {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        if (closed) return close();
        const key = keys.next();
        return key.done ? close() : key;
      },
      return: close,
    };
  }

  return {
    inspect(path: Path<K>): Inspection<L, B> {
      const node = find(path);
      if (!node) return { kind: 'missing' };
      if (node.kind === 'leaf') return { kind: 'leaf', value: node.value };
      return { kind: 'branch', branchKind: node.branchKind };
    },
    keys(
      path: Path<K>,
      check?: (count: number, bytes: number, keys: () => Iterable<K>) => void,
    ): Iterable<K> {
      const node = find(path);
      if (!node) return [];
      if (node.kind === 'leaf')
        throw new TreePathError(
          path,
          'Cannot enumerate a leaf',
          'not-a-branch',
        );
      check?.(node.children.size, node.keyBytes, () => node.children.keys());
      return iterateKeys(node);
    },
    readSubtree(path: Path<K>, visit?: Visit): Input<K, L, B> | undefined {
      const node = find(path);
      return node && toInput(node, visit);
    },
    set(path: Path<K>, input: Input<K, L, B>): void {
      if (!path.length) throw new RootReplacementError();
      replace(path, prepare(input, path));
    },
    delete(path: Path<K>): boolean {
      if (!path.length || !find(path)) return false;
      replace(path, undefined);
      return true;
    },
    push(path: Path<K>, input: Input<K, L, B>): K {
      if (!policy.allocate)
        throw new TreePathError(
          path,
          'Key allocation is unavailable',
          'key-allocation-unavailable',
        );
      const current = find(path);
      if (current?.kind === 'leaf') policy.onBlocked?.(path);
      const parent = current?.kind === 'branch' ? current : undefined;
      const key = policy.allocate(
        parent?.branchKind,
        maximumAllocationKey(parent),
        path,
      );
      const destination = [...path, key];
      replace(destination, prepare(input, destination));
      return key;
    },
  };
}

/** @deprecated Use createMemoryTree. This factory replaces blocking leaves. */
export function memoryTree<K, L, B>(
  options: MemoryTreeOptions<K, B>,
): SyncWritableTree<K, L, B> {
  return syncMemoryTree<K, L, B>(options);
}

function syncMemoryTree<K, L, B>(
  options: MemoryPolicy<K, L, B>,
): SyncWritableTree<K, L, B> {
  const {
    inspect,
    keys,
    set,
    delete: remove,
  } = createMemoryDriver<K, L, B>(options);
  return syncTree({ inspect, keys, set, delete: remove });
}

/** @deprecated Use createAsyncMemoryTree. This factory replaces blocking leaves. */
export function memoryTreeAsync<K, L, B>(
  options: MemoryTreeOptions<K, B>,
): AsyncWritableTree<K, L, B> {
  return asyncMemoryTree<K, L, B>(options);
}

function asyncMemoryTree<K, L, B>(
  options: MemoryPolicy<K, L, B>,
): AsyncWritableTree<K, L, B> {
  const driver = createMemoryDriver<K, L, B>(options);
  return asyncTree({
    async inspect(path) {
      return driver.inspect(path);
    },
    async *keys(path) {
      yield* driver.keys(path);
    },
    async set(path, input) {
      driver.set(path, input);
    },
    async delete(path) {
      return driver.delete(path);
    },
  });
}

function memoryTreePolicy<Key, LeafValue, BranchMetadata>(
  options: MemoryTreeCreationOptions<Key, BranchMetadata>,
): MemoryPolicy<Key, LeafValue, BranchMetadata> {
  if (
    options.whenLeafBlocksWrite !== undefined &&
    options.whenLeafBlocksWrite !== 'replace' &&
    options.whenLeafBlocksWrite !== 'reject'
  ) {
    throw new RangeError('whenLeafBlocksWrite must be reject or replace');
  }
  return {
    rootKind: options.rootBranchMetadata,
    parentKind(parentPath, childKey) {
      return options.metadataForImplicitBranch({
        branchPath: parentPath,
        childKey,
      });
    },
    ...(options.whenLeafBlocksWrite === 'replace'
      ? {}
      : {
          onBlocked(path: TreePath<Key>): never {
            throw new TreePathError(
              path,
              'A leaf blocks the requested write',
              'blocked-by-leaf',
            );
          },
        }),
  };
}

/** Creates a synchronous generic memory tree. The tree retains opaque leaf values by reference. */
export function createMemoryTree<Key, LeafValue, BranchMetadata>(
  options: MemoryTreeCreationOptions<Key, BranchMetadata>,
): SyncWritableTree<Key, LeafValue, BranchMetadata> {
  return syncMemoryTree(memoryTreePolicy(options));
}

/** Creates a generic memory tree immediately. Its operations are asynchronous. */
export function createAsyncMemoryTree<Key, LeafValue, BranchMetadata>(
  options: MemoryTreeCreationOptions<Key, BranchMetadata>,
): AsyncWritableTree<Key, LeafValue, BranchMetadata> {
  return asyncMemoryTree(memoryTreePolicy(options));
}
