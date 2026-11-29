import type {
  JsonPrimitive,
  JsonValue,
} from '../implementations/in-memory-json/kvas-in-memory-json-types';
import type { Input } from '../tree/types';
import type { Path } from '../tree/types';

export type { JsonPrimitive, JsonValue };
export type JsonKey = string | number;
/** Literal object-property strings and numeric array indexes. Numbers infer missing arrays. */
export type JsonPath = Path<JsonKey>;
/** JSON data accepted by writes, including deeply readonly literals. */
export type JsonInput = JsonPrimitive | JsonContainerInput;
export type JsonContainerInput =
  | { readonly [key: string]: JsonInput }
  | readonly JsonInput[];
/** Detached JSON object returned by a store read. */
export type JsonObject = { [key: string]: JsonValue };
/** Detached JSON array. A hole reads as undefined and serializes as null. */
export type JsonArray = JsonValue[];
/** Describes a JSON branch without materializing its children. */
export type JsonBranchMetadata =
  | { readonly type: 'object' }
  | { readonly type: 'array'; readonly length: number };
export type JsonBranch = JsonBranchMetadata;
export type JsonNode = Input<JsonKey, JsonPrimitive, JsonBranch>;
export interface JsonOptions {
  initial?: JsonContainerInput | undefined;
  onScalar?: 'replace' | 'error' | undefined;
}

/** Options for the explicitly named JSON store factories. */
export interface JsonStoreOptions {
  /** Initial document used only if the factory creates a missing document. Defaults to an empty object. */
  seedIfMissing?: JsonContainerInput | undefined;
  /** How a write handles a scalar that blocks its path. Defaults to rejection. */
  whenScalarBlocksWrite?: 'reject' | 'replace' | undefined;
}

export function toJsonOptions(options?: JsonStoreOptions): JsonOptions {
  const behavior = options?.whenScalarBlocksWrite;
  if (
    behavior !== undefined &&
    behavior !== 'reject' &&
    behavior !== 'replace'
  ) {
    throw new RangeError('whenScalarBlocksWrite must be reject or replace');
  }
  return {
    get initial() {
      return options?.seedIfMissing;
    },
    onScalar: behavior === 'replace' ? 'replace' : 'error',
  };
}
