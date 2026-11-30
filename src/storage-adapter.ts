import type { AsyncReadableTree, SyncReadableTree } from './tree/types';

type TreeView =
  | SyncReadableTree<unknown, unknown, unknown>
  | AsyncReadableTree<unknown, unknown, unknown>;

type StorageView = TreeView | { readonly tree: TreeView };

export interface StorageAdapter<
  Options,
  Result extends StorageView | Promise<StorageView>,
> {
  readonly backend: string;
  readonly client: string;
  readonly format: string;
  readonly id: string;
  readonly open: (options: Options) => Result;
}

/** Keeps concrete options and capabilities when registering a storage implementation. */
export function defineStorageAdapter<
  Backend extends string,
  Client extends string,
  Format extends string,
  Open extends (options: never) => StorageView | Promise<StorageView>,
>(definition: {
  backend: Backend;
  client: Client;
  format: Format;
  open: Open;
}) {
  const { backend, client, format, open } = definition;
  for (const name of [backend, client, format]) {
    if (typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
      throw new TypeError(
        'Adapter names must contain lowercase words or digits separated by hyphens',
      );
  }
  const id: `${Backend}_${Client}_${Format}` = `${backend}_${client}_${format}`;
  return Object.freeze({ backend, client, format, id, open });
}
