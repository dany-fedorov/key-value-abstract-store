import {
  decodeJson,
  encodeJson,
  normalizeJsonNode,
} from '../../src/json/codec';
import { branch, InvalidNodeError, leaf } from '../../src';
import type { JsonValue } from '../../src/json/types';

test('preserves trailing holes, explicit null, and independently copied objects', () => {
  const array = new Array<JsonValue>(4);
  array[1] = null;
  const object = { nested: [], array };
  const copy = decodeJson(encodeJson(object));
  expect(copy).toStrictEqual(object);
  expect(copy).not.toBe(object);
  delete array[1];
  expect(copy).toStrictEqual({ nested: [], array: [, null, , ,] });
});

test('rejects values outside the JSON contract', () => {
  const cycle: Record<string, JsonValue> = {};
  cycle['self'] = cycle;
  for (const value of [cycle, Infinity, new Date(), { bad: undefined }]) {
    expect(() => encodeJson(value)).toThrow(InvalidNodeError);
  }
  expect(Object.is(decodeJson(encodeJson(-0)), 0)).toBe(true);
});

test('materializes large sparse arrays with independent lengths and own entries', () => {
  const length = 500_000;
  const sparse = decodeJson(
    branch({ type: 'array', length }, [[10, leaf(null)]]),
  ) as JsonValue[];
  expect(Array.isArray(sparse)).toBe(true);
  expect(sparse).toHaveLength(length);
  expect(Object.keys(sparse)).toEqual(['10']);
  expect(sparse[10]).toBeNull();
  sparse[length - 1] = 'mutable';
  expect(sparse[length - 1]).toBe('mutable');
  const empty = decodeJson(branch({ type: 'array', length }, []));
  expect(empty).toHaveLength(length);
  expect(Object.keys(empty as JsonValue[])).toEqual([]);
});

test('validates explicit branch length and stores literal keys as own properties', () => {
  expect(() =>
    normalizeJsonNode(branch({ type: 'array', length: 1 }, [[1, leaf(null)]])),
  ).toThrow(InvalidNodeError);
  const value = decodeJson(
    encodeJson(JSON.parse('{"__proto__":1,"constructor":2,"":3}')),
  );
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  expect(Object.entries(value as object)).toEqual([
    ['__proto__', 1],
    ['constructor', 2],
    ['', 3],
  ]);
});
