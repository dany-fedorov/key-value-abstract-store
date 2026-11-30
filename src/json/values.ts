export type JsonObject<P extends JsonPrimitive> = { [x: string]: JsonValue<P> };
export type JsonCompositeKey = string | number;
export type JsonArray<P extends JsonPrimitive> = Array<JsonValue<P>>;
export type JsonPrimitive = string | number | boolean | null;
export type JsonComposite<P extends JsonPrimitive> =
  | JsonObject<P>
  | JsonArray<P>;
export type JsonValue<P extends JsonPrimitive = JsonPrimitive> =
  | P
  | JsonComposite<P>;
