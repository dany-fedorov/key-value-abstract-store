import { leaf, memoryTreeAsync } from '../../src';

test('a binary tree lists keys and inspects one leaf directly', async () => {
  const tree = memoryTreeAsync<string, Uint8Array, 'directory'>({
    rootKind: 'directory',
    parentKind: () => 'directory',
  });
  const files = tree.at(['icons']);
  await files.set(['logo'], leaf(Uint8Array.of(12, 34)));
  await files.set(['banner'], leaf(Uint8Array.of(56, 78)));
  expect(await files.inspect([])).toEqual({
    kind: 'branch',
    branchKind: 'directory',
  });
  const keys: string[] = [];
  for await (const key of files.keys([])) keys.push(key);
  expect(keys.sort()).toEqual(['banner', 'logo']);
  const logo = await files.inspect(['logo']);
  expect(logo).toEqual({ kind: 'leaf', value: Uint8Array.of(12, 34) });
});
