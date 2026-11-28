export type Path<K> = readonly K[];

export type Leaf<L> = { readonly kind: 'leaf'; readonly value: L };
export type Branch<K, L, B> = {
  readonly kind: 'branch';
  readonly branchKind: B;
  readonly entries: readonly (readonly [K, Input<K, L, B>])[];
};
export type Input<K, L, B> = Leaf<L> | Branch<K, L, B>;
export type Inspection<L, B> =
  | { kind: 'missing' }
  | Leaf<L>
  | { kind: 'branch'; branchKind: B };

export function leaf<L>(value: L): Leaf<L> {
  return { kind: 'leaf', value };
}

export function branch<K, L, B>(
  branchKind: B,
  entries: Branch<K, L, B>['entries'],
): Branch<K, L, B> {
  return { kind: 'branch', branchKind, entries };
}

export interface SyncReadTree<K, L, B> {
  at(path: Path<K>): SyncReadTree<K, L, B>;
  inspect(path: Path<K>): Inspection<L, B>;
  keys(path: Path<K>): Iterable<K>;
}

export interface SyncTree<K, L, B> extends SyncReadTree<K, L, B> {
  at(path: Path<K>): SyncTree<K, L, B>;
  set(path: Path<K>, node: Input<K, L, B>): void;
  delete(path: Path<K>): boolean;
}

export interface SyncAllocatingTree<K, L, B> extends SyncTree<K, L, B> {
  at(path: Path<K>): SyncAllocatingTree<K, L, B>;
  push(path: Path<K>, node: Input<K, L, B>): K;
}
export type SyncReadDriver<K, L, B> = Omit<SyncReadTree<K, L, B>, 'at'>;
export type SyncWriteDriver<K, L, B> = Omit<SyncTree<K, L, B>, 'at'>;
export type SyncAllocatingDriver<K, L, B> = Omit<
  SyncAllocatingTree<K, L, B>,
  'at'
>;

export interface AsyncReadTree<K, L, B> {
  at(path: Path<K>): AsyncReadTree<K, L, B>;
  inspect(path: Path<K>): Promise<Inspection<L, B>>;
  keys(path: Path<K>): AsyncIterable<K>;
}

export interface AsyncTree<K, L, B> extends AsyncReadTree<K, L, B> {
  at(path: Path<K>): AsyncTree<K, L, B>;
  set(path: Path<K>, node: Input<K, L, B>): Promise<void>;
  delete(path: Path<K>): Promise<boolean>;
}

export interface AsyncAllocatingTree<K, L, B> extends AsyncTree<K, L, B> {
  at(path: Path<K>): AsyncAllocatingTree<K, L, B>;
  push(path: Path<K>, node: Input<K, L, B>): Promise<K>;
}
export type AsyncReadDriver<K, L, B> = Omit<AsyncReadTree<K, L, B>, 'at'>;
export type AsyncWriteDriver<K, L, B> = Omit<AsyncTree<K, L, B>, 'at'>;
export type AsyncAllocatingDriver<K, L, B> = Omit<
  AsyncAllocatingTree<K, L, B>,
  'at'
>;
