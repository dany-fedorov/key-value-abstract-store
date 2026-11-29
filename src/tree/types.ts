/** Root-relative keys for a driver, or view-relative keys for a scoped tree. */
export type TreePath<Key> = readonly Key[];
/** @deprecated Use TreePath. */
export type Path<K> = TreePath<K>;

export type Leaf<L> = { readonly kind: 'leaf'; readonly value: L };
export type Branch<K, L, B> = {
  readonly kind: 'branch';
  readonly branchKind: B;
  readonly entries: readonly (readonly [K, Input<K, L, B>])[];
};
/** A leaf value or explicit subtree to write. */
export type TreeNodeInput<Key, LeafValue, BranchMetadata> =
  | Leaf<LeafValue>
  | Branch<Key, LeafValue, BranchMetadata>;
/** @deprecated Use TreeNodeInput. */
export type Input<K, L, B> = TreeNodeInput<K, L, B>;
/** Shallow observation of a missing node, leaf, or branch. */
export type NodeInspection<LeafValue, BranchMetadata> =
  | { readonly kind: 'missing' }
  | Leaf<LeafValue>
  | { readonly kind: 'branch'; readonly branchKind: BranchMetadata };
/** @deprecated Use NodeInspection. */
export type Inspection<L, B> = NodeInspection<L, B>;

/** Wraps an opaque value. The generic memory tree retains it by reference. */
export function leaf<L>(value: L): Leaf<L> {
  return { kind: 'leaf', value };
}

/** Describes a subtree from its metadata and keyed child nodes. */
export function branch<K, L, B>(
  metadata: B,
  entries: Branch<K, L, B>['entries'],
): Branch<K, L, B> {
  return { kind: 'branch', branchKind: metadata, entries };
}

/** @deprecated Use SyncReadableTree. */
export interface SyncReadTree<K, L, B> {
  /** @deprecated Use viewAt. */
  at(path: Path<K>): SyncReadTree<K, L, B>;
  /** @deprecated Use inspectNode. */
  inspect(path: Path<K>): Inspection<L, B>;
  /** @deprecated Use childKeys. */
  keys(path: Path<K>): Iterable<K>;
}

/** @deprecated Use SyncWritableTree. */
export interface SyncTree<K, L, B> extends SyncReadTree<K, L, B> {
  /** @deprecated Use viewAt. */
  at(path: Path<K>): SyncTree<K, L, B>;
  set(path: Path<K>, node: Input<K, L, B>): void;
  delete(path: Path<K>): boolean;
}

/** @deprecated Use SyncTreeWithGeneratedKeys. */
export interface SyncAllocatingTree<K, L, B> extends SyncTree<K, L, B> {
  /** @deprecated Use viewAt. */
  at(path: Path<K>): SyncAllocatingTree<K, L, B>;
  /** @deprecated Use insertChildWithGeneratedKey. */
  push(path: Path<K>, node: Input<K, L, B>): K;
}
/** Provides shallow inspection and immediate children for absolute paths. */
export interface SyncReadableTreeDriver<Key, LeafValue, BranchMetadata> {
  /** Reads the selected node itself, leaving child enumeration to keys. */
  inspect(
    absolutePath: TreePath<Key>,
  ): NodeInspection<LeafValue, BranchMetadata>;
  /** Enumerates immediate keys. Callers close or exhaust resource-backed iterators. */
  keys(absolutePath: TreePath<Key>): Iterable<Key>;
}

/** Provides readable operations and whole-path writes. */
export interface SyncWritableTreeDriver<Key, LeafValue, BranchMetadata>
  extends SyncReadableTreeDriver<Key, LeafValue, BranchMetadata> {
  set(
    absolutePath: TreePath<Key>,
    node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
  ): void;
  delete(absolutePath: TreePath<Key>): boolean;
}

/** Adds a child while generating its key. */
export interface SyncTreeDriverWithGeneratedKeys<Key, LeafValue, BranchMetadata>
  extends SyncWritableTreeDriver<Key, LeafValue, BranchMetadata> {
  push(
    absoluteParentPath: TreePath<Key>,
    node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
  ): Key;
}

/** @deprecated Use SyncReadableTreeDriver. */
export type SyncReadDriver<K, L, B> = SyncReadableTreeDriver<K, L, B>;
/** @deprecated Use SyncWritableTreeDriver. */
export type SyncWriteDriver<K, L, B> = SyncWritableTreeDriver<K, L, B>;
/** @deprecated Use SyncTreeDriverWithGeneratedKeys. */
export type SyncAllocatingDriver<K, L, B> = SyncTreeDriverWithGeneratedKeys<
  K,
  L,
  B
>;

/** A live read view over a tree. */
export interface SyncReadableTree<Key, LeafValue, BranchMetadata>
  extends SyncReadTree<Key, LeafValue, BranchMetadata> {
  readonly viewPath: TreePath<Key>;
  /** @deprecated Use viewAt. */
  at(path: TreePath<Key>): SyncReadableTree<Key, LeafValue, BranchMetadata>;
  /** Selects a live relative view without performing I/O. */
  viewAt(path: TreePath<Key>): SyncReadableTree<Key, LeafValue, BranchMetadata>;
  /** Inspects this view or a relative path, leaving descendants unread. */
  inspectNode(path?: TreePath<Key>): NodeInspection<LeafValue, BranchMetadata>;
  /** Iterates immediate present keys in unspecified order. Close or exhaust resource-backed iterators. */
  childKeys(path?: TreePath<Key>): Iterable<Key>;
}

/** A live tree view that can replace and remove nodes. */
export interface SyncWritableTree<Key, LeafValue, BranchMetadata>
  extends SyncTree<Key, LeafValue, BranchMetadata>,
    SyncReadableTree<Key, LeafValue, BranchMetadata> {
  /** @deprecated Use viewAt. */
  at(path: TreePath<Key>): SyncWritableTree<Key, LeafValue, BranchMetadata>;
  viewAt(path: TreePath<Key>): SyncWritableTree<Key, LeafValue, BranchMetadata>;
}

/** A writable tree view that supports generated child keys. */
export interface SyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>
  extends SyncAllocatingTree<Key, LeafValue, BranchMetadata>,
    SyncWritableTree<Key, LeafValue, BranchMetadata> {
  at(
    path: TreePath<Key>,
  ): SyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>;
  viewAt(
    path: TreePath<Key>,
  ): SyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>;
  /** Inserts under the given relative parent path and returns the generated key. */
  insertChildWithGeneratedKey(
    parentPath: TreePath<Key>,
    node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
  ): Key;
}

/** @deprecated Use AsyncReadableTree. */
export interface AsyncReadTree<K, L, B> {
  /** @deprecated Use viewAt. */
  at(path: Path<K>): AsyncReadTree<K, L, B>;
  /** @deprecated Use inspectNode. */
  inspect(path: Path<K>): Promise<Inspection<L, B>>;
  /** @deprecated Use childKeys. */
  keys(path: Path<K>): AsyncIterable<K>;
}

/** @deprecated Use AsyncWritableTree. */
export interface AsyncTree<K, L, B> extends AsyncReadTree<K, L, B> {
  /** @deprecated Use viewAt. */
  at(path: Path<K>): AsyncTree<K, L, B>;
  set(path: Path<K>, node: Input<K, L, B>): Promise<void>;
  delete(path: Path<K>): Promise<boolean>;
}

/** @deprecated Use AsyncTreeWithGeneratedKeys. */
export interface AsyncAllocatingTree<K, L, B> extends AsyncTree<K, L, B> {
  /** @deprecated Use viewAt. */
  at(path: Path<K>): AsyncAllocatingTree<K, L, B>;
  /** @deprecated Use insertChildWithGeneratedKey. */
  push(path: Path<K>, node: Input<K, L, B>): Promise<K>;
}
/** Provides shallow inspection and immediate children for absolute paths. */
export interface AsyncReadableTreeDriver<Key, LeafValue, BranchMetadata> {
  /** Reads the selected node itself, leaving child enumeration to keys. */
  inspect(
    absolutePath: TreePath<Key>,
  ): Promise<NodeInspection<LeafValue, BranchMetadata>>;
  /** Enumerates immediate keys. Callers close or exhaust resource-backed iterators. */
  keys(absolutePath: TreePath<Key>): AsyncIterable<Key>;
}

/** Provides readable operations and whole-path writes. */
export interface AsyncWritableTreeDriver<Key, LeafValue, BranchMetadata>
  extends AsyncReadableTreeDriver<Key, LeafValue, BranchMetadata> {
  set(
    absolutePath: TreePath<Key>,
    node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
  ): Promise<void>;
  delete(absolutePath: TreePath<Key>): Promise<boolean>;
}

/** Adds a child while generating its key. */
export interface AsyncTreeDriverWithGeneratedKeys<
  Key,
  LeafValue,
  BranchMetadata,
> extends AsyncWritableTreeDriver<Key, LeafValue, BranchMetadata> {
  push(
    absoluteParentPath: TreePath<Key>,
    node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
  ): Promise<Key>;
}

/** @deprecated Use AsyncReadableTreeDriver. */
export type AsyncReadDriver<K, L, B> = AsyncReadableTreeDriver<K, L, B>;
/** @deprecated Use AsyncWritableTreeDriver. */
export type AsyncWriteDriver<K, L, B> = AsyncWritableTreeDriver<K, L, B>;
/** @deprecated Use AsyncTreeDriverWithGeneratedKeys. */
export type AsyncAllocatingDriver<K, L, B> = AsyncTreeDriverWithGeneratedKeys<
  K,
  L,
  B
>;

/** A live read view over a tree. */
export interface AsyncReadableTree<Key, LeafValue, BranchMetadata>
  extends AsyncReadTree<Key, LeafValue, BranchMetadata> {
  readonly viewPath: TreePath<Key>;
  /** @deprecated Use viewAt. */
  at(path: TreePath<Key>): AsyncReadableTree<Key, LeafValue, BranchMetadata>;
  /** Selects a live relative view without performing I/O. */
  viewAt(
    path: TreePath<Key>,
  ): AsyncReadableTree<Key, LeafValue, BranchMetadata>;
  /** Inspects this view or a relative path, leaving descendants unread. */
  inspectNode(
    path?: TreePath<Key>,
  ): Promise<NodeInspection<LeafValue, BranchMetadata>>;
  /** Iterates immediate present keys in unspecified order. Close or exhaust resource-backed iterators. */
  childKeys(path?: TreePath<Key>): AsyncIterable<Key>;
}

/** A live tree view that can replace and remove nodes. */
export interface AsyncWritableTree<Key, LeafValue, BranchMetadata>
  extends AsyncTree<Key, LeafValue, BranchMetadata>,
    AsyncReadableTree<Key, LeafValue, BranchMetadata> {
  /** @deprecated Use viewAt. */
  at(path: TreePath<Key>): AsyncWritableTree<Key, LeafValue, BranchMetadata>;
  viewAt(
    path: TreePath<Key>,
  ): AsyncWritableTree<Key, LeafValue, BranchMetadata>;
}

/** A writable tree view that supports generated child keys. */
export interface AsyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>
  extends AsyncAllocatingTree<Key, LeafValue, BranchMetadata>,
    AsyncWritableTree<Key, LeafValue, BranchMetadata> {
  at(
    path: TreePath<Key>,
  ): AsyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>;
  viewAt(
    path: TreePath<Key>,
  ): AsyncTreeWithGeneratedKeys<Key, LeafValue, BranchMetadata>;
  /** Inserts under the given relative parent path and returns the generated key. */
  insertChildWithGeneratedKey(
    parentPath: TreePath<Key>,
    node: TreeNodeInput<Key, LeafValue, BranchMetadata>,
  ): Promise<Key>;
}
