import type { AsyncReadableTree } from '../src';

export async function readLogo(
  tree: AsyncReadableTree<string, Uint8Array, 'directory'>,
) {
  const assets = tree.viewAt(['assets']);
  const names: string[] = [];
  for await (const name of assets.childKeys()) names.push(name);
  const logo = await assets.inspectNode(['logo']);
  if (logo.kind !== 'leaf') throw new Error('Missing logo');
  return { names, logo: logo.value };
}
