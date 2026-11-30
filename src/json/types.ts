import type { Input } from '../tree/types';
import type { Path } from '../tree/types';
import type { JsonStoreLimits } from './limits';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue<P extends JsonPrimitive = JsonPrimitive> =
  | P
  | JsonComposite<P>;
export type JsonComposite<P extends JsonPrimitive> =
  | JsonObject<P>
  | JsonArray<P>;
export type JsonKey = string | number;
/** Literal object-property strings and numeric array indexes. Numbers infer missing arrays. */
export type JsonPath = Path<JsonKey>;
/** JSON data accepted by writes, including deeply readonly literals. */
export type JsonInput = JsonPrimitive | JsonContainerInput;
export type JsonContainerInput =
  | { readonly [key: string]: JsonInput }
  | readonly JsonInput[];
/** Detached JSON object returned by a store read. */
export type JsonObject<P extends JsonPrimitive = JsonPrimitive> = {
  [key: string]: JsonValue<P>;
};
/** Detached JSON array. A hole reads as undefined and serializes as null. */
export type JsonArray<P extends JsonPrimitive = JsonPrimitive> = JsonValue<P>[];
/** Describes a JSON branch without materializing its children. */
export type JsonBranchMetadata =
  | { readonly type: 'object' }
  | { readonly type: 'array'; readonly length: number };
/** @deprecated Use JsonBranchMetadata. */
export type JsonBranch = JsonBranchMetadata;
export type JsonNode = Input<JsonKey, JsonPrimitive, JsonBranch>;
/** @deprecated Use JsonStoreOptions with the named factories. */
export interface JsonOptions {
  initial?: JsonContainerInput | undefined;
  onScalar?: 'replace' | 'error' | undefined;
  limits?: JsonStoreLimits | undefined;
}

/** Options for the explicitly named JSON store factories. */
export interface JsonStoreOptions {
  /** Reserved for the original factories. Use seedIfMissing on the named factories. */
  initial?: never;
  /** Reserved for the original factories. Use whenScalarBlocksWrite on the named factories. */
  onScalar?: never;
  /** Initial document used only if the factory creates a missing document. Defaults to an empty object. */
  seedIfMissing?: JsonContainerInput | undefined;
  /** How a write handles a scalar that blocks its path. Defaults to rejection. */
  whenScalarBlocksWrite?: 'reject' | 'replace' | undefined;
  /** Bounds input, subtree reads, and key enumeration. */
  limits?: JsonStoreLimits | undefined;
}

export function toJsonOptions(options?: JsonStoreOptions): JsonOptions {
  if (options && ('initial' in options || 'onScalar' in options)) {
    throw new TypeError(
      'Use seedIfMissing and whenScalarBlocksWrite with the named JSON store factories',
    );
  }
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
    limits: options?.limits,
  };
}
