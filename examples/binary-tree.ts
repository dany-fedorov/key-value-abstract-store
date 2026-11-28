import type { AsyncReadTree } from '../src';

export async function readLogo(
  tree: AsyncReadTree<string, Uint8Array, 'directory'>,
) {
  const assets = tree.at(['assets']);
  const names: string[] = [];
  for await (const name of assets.keys([])) names.push(name);
  const logo = await assets.inspect(['logo']);
  if (logo.kind !== 'leaf') throw new Error('Missing logo');
  return { names, logo: logo.value };
}
