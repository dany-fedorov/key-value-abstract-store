export type JsonObjectUnconstrained<P> = {
  [x: string]: JsonValueUnconstrained<P>;
};
export type JsonArrayUnconstrained<P> = Array<JsonValueUnconstrained<P>>;
export type JsonCompositeUnconstrained<P> =
  | JsonObjectUnconstrained<P>
  | JsonArrayUnconstrained<P>;
export type JsonValueUnconstrained<P> = P | JsonCompositeUnconstrained<P>;

export type {
  JsonObject,
  JsonCompositeKey,
  JsonArray,
  JsonPrimitive,
  JsonComposite,
  JsonValue,
} from '../../json/values';
