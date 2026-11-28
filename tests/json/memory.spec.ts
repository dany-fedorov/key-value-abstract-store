import { InvalidNodeError, memoryJson, memoryJsonAsync } from '../../src';
import type { JsonValue } from '../../src';
import { jsonContract } from '../contracts/json';

jsonContract('sync memory', memoryJson);
jsonContract('async memory', memoryJsonAsync);

test('async conversion reports invalid input as a promise rejection', async () => {
  const store = memoryJsonAsync();
  await expect(
    store.set(['bad'], undefined as unknown as JsonValue),
  ).rejects.toBeInstanceOf(InvalidNodeError);
});
