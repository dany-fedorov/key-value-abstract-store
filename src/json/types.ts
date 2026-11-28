import type {
  JsonComposite,
  JsonPrimitive,
  JsonValue,
} from '../implementations/in-memory-json/kvas-in-memory-json-types';
import type { Input } from '../tree/types';

export type { JsonPrimitive, JsonValue };
export type JsonKey = string | number;
export type JsonBranch =
  | { readonly type: 'object' }
  | { readonly type: 'array'; readonly length: number };
export type JsonNode = Input<JsonKey, JsonPrimitive, JsonBranch>;
export interface JsonOptions {
  initial?: JsonComposite<JsonPrimitive>;
  onScalar?: 'replace' | 'error';
}
