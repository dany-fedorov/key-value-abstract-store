import { allocateJsonKey } from '../../src/json/policy';
import { TreePathError } from '../../src';

test('object allocation uses canonical decimal keys and arbitrary precision', () => {
  expect(
    allocateJsonKey({ type: 'object' }, ['9', '10', '01', 'label'], []),
  ).toBe('11');
  expect(allocateJsonKey({ type: 'object' }, ['9007199254740993'], [])).toBe(
    '9007199254740994',
  );
});

test('array allocation respects the length even when all slots are holes', () => {
  expect(allocateJsonKey({ type: 'array', length: 4 }, [], [])).toBe(4);
  expect(() =>
    allocateJsonKey({ type: 'array', length: 4294967295 }, [], []),
  ).toThrow(TreePathError);
});
