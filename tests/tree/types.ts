import { asyncTree, leaf, syncTree } from '../../src';
import type { Inspection, SyncWriteDriver } from '../../src';

export async function checkTreeTypes(
  driver: SyncWriteDriver<symbol, Uint8Array, 'directory'>,
) {
  const key = Symbol('file');
  const view = syncTree(driver).at([key]);
  view.set([], leaf(Uint8Array.of(1)));
  const node = view.inspect([]);
  if (node.kind === 'leaf') {
    const bytes: Uint8Array = node.value;
    view.set([], leaf(bytes));
  }
  // @ts-expect-error A writable driver without allocation does not expose push.
  view.push([], leaf(Uint8Array.of(2)));

  const reader = asyncTree({
    async inspect(
      _path: readonly symbol[],
    ): Promise<Inspection<Uint8Array, 'directory'>> {
      return { kind: 'missing' };
    },
    async *keys(_path: readonly symbol[]) {
      yield key;
    },
  }).at([]);
  // @ts-expect-error A read-only driver does not expose set.
  await reader.set([key], leaf(Uint8Array.of(3)));
}
