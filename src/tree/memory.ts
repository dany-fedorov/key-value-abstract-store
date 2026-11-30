import {
  InvalidNodeError,
  RootReplacementError,
  TreePathError,
} from './errors';
import { asyncTree, syncTree } from './scope';
import type {
  AsyncWritableTree,
  Input,
  Inspection,
  Path,
  SyncWritableTree,
  TreePath,
} from './types';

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
  validateKey?(kind: B, key: K, path: Path<K>): void;
  normalizeInput?(node: Input<K, L, B>, depth: number): Input<K, L, B>;
  onInsert?(kind: B, key: K): B;
  onBlocked?(path: Path<K>): void;
  allocate?(kind: B | undefined, keys: Iterable<K>, path: Path<K>): K;
}

type BranchNode<K, L, B> = {
  kind: 'branch';
  branchKind: B;
  children: Map<K, Node<K, L, B>>;
  activeKeyIterators?: number;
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
  });

  function build(
    input: Input<K, L, B>,
    ancestors = new Set<Input<K, L, B>>(),
  ): Node<K, L, B> {
    if (input.kind === 'leaf') return { kind: 'leaf', value: input.value };
    if (ancestors.has(input))
      throw new InvalidNodeError('A branch cannot contain itself');
    ancestors.add(input);
    const children = new Map<K, Node<K, L, B>>();
    for (const [key, child] of input.entries) {
      if (children.has(key)) throw new InvalidNodeError('Duplicate branch key');
      children.set(key, build(child, ancestors));
    }
    ancestors.delete(input);
    return { kind: 'branch', branchKind: input.branchKind, children };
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

  function prepare(input: Input<K, L, B>, depth = 0): Node<K, L, B> {
    return build(
      policy.normalizeInput ? policy.normalizeInput(input, depth) : input,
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
      policy.validateKey?.(node.branchKind, key, path.slice(0, index + 1));
      node = node.children.get(key);
    }
    return node;
  }

  function replace(path: Path<K>, node: Node<K, L, B> | undefined) {
    const edits: { parent: BranchNode<K, L, B>; key: K; branchKind: B }[] = [];
    let current: Node<K, L, B> | undefined = root;
    for (const [depth, key] of path.entries()) {
      if (current?.kind === 'leaf') policy.onBlocked?.(path.slice(0, depth));
      const parent: BranchNode<K, L, B> =
        current?.kind === 'branch'
          ? current
          : empty(policy.parentKind(path.slice(0, depth), key));
      policy.validateKey?.(parent.branchKind, key, path.slice(0, depth + 1));
      edits.push({ parent, key, branchKind: parent.branchKind });
      current = parent.children.get(key);
    }

    // Finish policy checks before changing any reachable branch.
    if (policy.onInsert) {
      for (let index = edits.length - 1; index >= 0; index--) {
        const edit = edits[index]!;
        if (node !== undefined || index < edits.length - 1)
          edit.branchKind = policy.onInsert(edit.branchKind, edit.key);
      }
    }
    edits.reverse();
    let child = node;
    for (const { parent, key, branchKind } of edits) {
      const changesMembership =
        parent.children.has(key) !== (child !== undefined);
      if (changesMembership && parent.activeKeyIterators) {
        parent.children = new Map(parent.children);
        delete parent.activeKeyIterators;
      }
      if (child === undefined) parent.children.delete(key);
      else parent.children.set(key, child);
      parent.branchKind = branchKind;
      child = parent;
    }
    if (child === undefined) throw new RootReplacementError();
    root = child;
  }

  function iterateKeys(branch: BranchNode<K, L, B>): IterableIterator<K> {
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
    keys(path: Path<K>, visit?: (key: K) => void): Iterable<K> {
      const node = find(path);
      if (!node) return [];
      if (node.kind === 'leaf')
        throw new TreePathError(
          path,
          'Cannot enumerate a leaf',
          'not-a-branch',
        );
      if (!visit) return iterateKeys(node);
      return Array.from(node.children.keys(), (key) => {
        visit(key);
        return key;
      }).values();
    },
    readSubtree(path: Path<K>, visit?: Visit): Input<K, L, B> | undefined {
      const node = find(path);
      return node && toInput(node, visit);
    },
    set(path: Path<K>, input: Input<K, L, B>): void {
      if (!path.length) throw new RootReplacementError();
      replace(path, prepare(input, path.length));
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
        parent?.children.keys() ?? [],
        path,
      );
      replace([...path, key], prepare(input, path.length + 1));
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
