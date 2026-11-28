import { InvalidNodeError, memoryJson, memoryJsonAsync } from '../../src';
import type { JsonValue } from '../../src';
import { syncJsonView } from '../../src/json/store';
import { leaf } from '../../src';
import { jsonContract } from '../contracts/json';

jsonContract('sync memory', memoryJson);
jsonContract('async memory', memoryJsonAsync);

test('async conversion reports invalid input as a promise rejection', async () => {
  const store = memoryJsonAsync();
  await expect(
    store.set(['bad'], undefined as unknown as JsonValue),
  ).rejects.toBeInstanceOf(InvalidNodeError);
});

test('a scoped JSON view dispatches one operation at the requested read depth', () => {
  const reads: unknown[] = [];
  const view = syncJsonView({
    inspect(path) {
      reads.push(['inspect', path]);
      return { kind: 'branch', branchKind: { type: 'object' } };
    },
    keys(path) {
      reads.push(['keys', path]);
      return ['theme', 'locale'];
    },
    readSubtree(path) {
      reads.push(['readSubtree', path]);
      return leaf('dark');
    },
    set() {},
    delete: () => false,
    push: () => 0,
  }).at(['user']);

  expect(reads).toEqual([]);
  expect(view.tree.inspect(['preferences'])).toMatchObject({ kind: 'branch' });
  for (const key of view.tree.keys(['preferences'])) {
    expect(key).toBe('theme');
    break;
  }
  expect(view.get(['preferences', 'theme'])).toBe('dark');
  expect(reads).toEqual([
    ['inspect', ['user', 'preferences']],
    ['keys', ['user', 'preferences']],
    ['readSubtree', ['user', 'preferences', 'theme']],
  ]);
});
