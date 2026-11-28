# KVAS Tree and JSON Store Implementation Plan

> For agentic workers, use the executing-plans skill to implement this plan task by task. Each checkbox marks work for the implementation phase.

**Goal** — Ship two equally supported TypeScript APIs. Application authors use a JSON store with interchangeable memory and PostgreSQL backends. Library authors use a generic tree with their own keys, leaves and branch kinds.

**Architecture** — Both interfaces use immutable path prefixes and an adapter that receives a complete root-relative operation. A JSON store exposes its scoped tree and adds detached subtree reads and JavaScript value conversion. The generic tree has no dependency on JSON conversion or PostgreSQL.

**Stack** — The repository uses TypeScript 4.7.4 in the lockfile, strict Node 16 compiler settings, Jest 28, ts-jest and pnpm lockfile format 5.4. Use PostgreSQL and a caller-supplied node-postgres pool for the first persistent adapter.

**Spec** — The [public contract](#public-contract) below records the agreed design. The two [release programs](#8-ship-the-two-consumer-programs-and-verify-the-package) are its end-to-end acceptance tests.

## Global constraints

- Keep both audiences on the release path. The generic tree must work with opaque, non-JSON leaves and custom keys. The same application function must run against async memory and PostgreSQL.
- Sync methods return ordinary values and iterables. Async methods return promises and async iterables. A scoped view is synchronous to create in either mode.
- Preserve mixed object/array path creation, default scalar replacement, sparse arrays, generated keys and protection of the absolute root. A JSON read returns a detached value.
- Every successful JSON mutation, including implicit parent creation, is atomic within one root. An error during validation or mutation must leave the previous committed state intact. A network failure during commit can leave the caller uncertain about the outcome.
- Add the new interfaces alongside the existing top-level `core` and `inMemoryJson` namespaces. The migration is opt-in. Keep the existing legacy suite as a separate compatibility check.

## Starting point

Baseline commit `0949d24`. [The example](../../../tests/main.ts) demonstrates both raw map access and subtree conversion. [The existing path engine](../../../src/core/kvas-map-operations.ts) has separate sync and async traversals. Its async missing-parent creation calls sync operations. [The memory adapter](../../../src/implementations/in-memory-json/kvas-in-memory-json-map.ts) uses JavaScript hosts, deletes array slots in place, and sorts candidate push keys with the default sort. Its converter returns the underlying host. Reuse the existing JSON type definitions and examples. Treat those implementation details as regression cases when building the new interfaces.

The nine existing specs use the sync memory container and include snapshots of class internals. Keep them for legacy behavior and write new assertions against public results. Before implementation, install from the lockfile with a compatible pnpm (7.x), run `pnpm test --runInBand`, `pnpm exec tsc --noEmit -p tsconfig.json` and `pnpm run build`, and record the baseline for each. Jest's isolated transpilation makes the independent type check important. The package currently declares `./lib/index.js`, the compiler targets `dist`, and the publish script moves its contents. Task 8 checks the actual installable package.

## Public contract

| Operation | Generic tree | JSON store |
| --- | --- | --- |
| Select a location | `at(path)` returns a live relative view with the same capabilities and mode. | Same. `store.at(p).tree` addresses the same data as `store.tree.at(p)`. |
| Read a node | `inspect(path)` returns missing, leaf with value, or branch with kind. Branch inspection loads metadata only. | `get(path)` returns a detached subtree or `undefined` for absence. Stored `null` is a value. |
| Enumerate | `keys(path)` yields immediate, present children. A missing location yields zero keys. Enumerating a leaf raises a path error. Order is unspecified. | Use `store.tree.keys(path)`. |
| Replace | `set(path, leaf(value))` or `set(path, branch(kind, entries))` replaces the addressed node and returns void. | `set(path, value)` accepts a JSON value. |
| Delete | `delete(path)` returns whether a node was removed. | Same. Array deletion leaves a hole and retains length. |
| Allocate | A tree with allocation support exposes `push(path, node)` and returns the allocated key. | `push(path, value)` returns a number for an array or a decimal string for an object. |

Paths are `readonly K[]`. Copy the segment sequence at the call boundary. An empty relative path denotes the selected node. At the absolute root, reading and pushing are allowed, setting raises a root error, and deletion returns false. Opening an empty JSON store creates an object root. An array can be provided at creation. Scoping to a missing path performs zero I/O and creates nothing. A saved scope sees a later replacement of any ancestor.

For JSON, string keys address objects; integer indexes from 0 through 4294967294 address arrays. Treat dots, slashes, empty strings and numeric-looking strings as literal object keys. At a missing parent, infer its shape from the next segment. For a missing push destination choose an array. A scalar encountered *above* a set destination or *at or above* a push destination is replaced by default; opening with `onScalar: 'error'` rejects that traversal. Replacing the addressed scalar with `set` is always valid. A wrong segment kind on an existing branch is a path error. Descending through a leaf for a lookup yields missing; deleting there returns false.

For a generic tree the adapter defines valid keys, branch inference and allocation. A read-only tree can expose just navigation. A writable tree can add replacement and deletion without offering allocation. Reserve `undefined` as the JSON missing result; a generic tree can store `leaf(undefined)`. Proposed error classes are `TreePathError` (including the offending path), `RootMutationError` and `InvalidNodeError`. Sync callers can catch these; async callers receive a rejected promise or an iteration error. Keep driver errors distinguishable from a missing node.

### File map and delivery order

Paths below are proposed additions unless marked existing. Each step builds on the previous public contracts.

| Step | Source ownership | Verification |
| --- | --- | --- |
| 1. Types and scopes | `src/tree/types.ts`, `src/tree/scope.ts`, `src/tree/errors.ts`, existing `src/index.ts` | `tests/tree/types.ts`, `tests/tree/scope.spec.ts` |
| 2. Generic memory tree | `src/tree/memory.ts` | `tests/tree/memory.spec.ts`, `tests/tree/binary.spec.ts` |
| 3. JSON rules and codec | `src/json/types.ts`, `src/json/codec.ts`, `src/json/policy.ts` | `tests/json/codec.spec.ts`, `tests/json/policy.spec.ts` |
| 4. JSON views and memory factories | `src/json/store.ts`, `src/json/memory.ts`, existing `src/index.ts` | `tests/contracts/json.ts`, `tests/json/memory.spec.ts` |
| 5. PostgreSQL storage and reads | `src/postgres/schema.ts`, `src/postgres/read.ts`, `src/postgres/adapter.ts`, existing manifest, lockfile and Jest config | `jest.postgres.config.ts`, `tests/postgres/fixture.ts`, `tests/postgres/read.spec.ts` |
| 6. PostgreSQL mutations | `src/postgres/write.ts`, `src/postgres/adapter.ts`, existing `src/index.ts` | `tests/postgres/write.spec.ts`, `tests/postgres/contract.spec.ts` |
| 7. Contention and recovery | PostgreSQL transaction code from steps 5–6 | `tests/postgres/atomicity.spec.ts` |
| 8. Consumer programs and distribution | `examples/preferences.ts`, `examples/binary-tree.ts`, existing `README.md`, `package.json` and `tsconfig.json` | `tests/examples.spec.ts`, `tests/postgres/examples.spec.ts`, `scripts/check-package.cjs` |

## 1. Define the tree types and prove that scopes forward whole paths

- [ ] Add the inspection and input types to `src/tree/types.ts`. Inspection is shallow. A branch input can recursively contain other nodes. Represent entries as readonly key/node pairs so an adapter can accept non-string keys. Provide inference-friendly `leaf(value)` and `branch(kind, entries)` constructors. Keep the optional capabilities in the public types.

```ts
type Path<K> = readonly K[];
type Inspection<L, B> =
  | { kind: 'missing' }
  | { kind: 'leaf'; value: L }
  | { kind: 'branch'; branchKind: B };
type Input<K, L, B> =
  | { kind: 'leaf'; value: L }
  | { kind: 'branch'; branchKind: B; entries: readonly (readonly [K, Input<K, L, B>])[] };

interface AsyncReadTree<K, L, B> {
  at(path: Path<K>): AsyncReadTree<K, L, B>;
  inspect(path: Path<K>): Promise<Inspection<L, B>>;
  keys(path: Path<K>): AsyncIterable<K>;
}
interface AsyncTree<K, L, B> extends AsyncReadTree<K, L, B> {
  at(path: Path<K>): AsyncTree<K, L, B>;
  set(path: Path<K>, node: Input<K, L, B>): Promise<void>;
  delete(path: Path<K>): Promise<boolean>;
}
interface AsyncAllocatingTree<K, L, B> extends AsyncTree<K, L, B> {
  at(path: Path<K>): AsyncAllocatingTree<K, L, B>;
  push(path: Path<K>, node: Input<K, L, B>): Promise<K>;
}
```

- [ ] Define the matching `SyncReadTree`, `SyncTree` and `SyncAllocatingTree` with direct returns and `Iterable<K>`. Export the types, constructors, errors, and `syncTree(driver)` / `asyncTree(driver)` for third-party adapters. Each driver implements the corresponding operations with absolute paths; its type is the matching interface with `at` omitted. Order constructor overloads from allocating to writable to read-only, so inference retains the strongest capability. Add type fixtures for a symbol key, a `Uint8Array` leaf, a read-only tree without `set`, and a writable tree without `push`. Use `@ts-expect-error` only on intentional negative fixtures. A scope must retain its parent's static capabilities.
- [ ] Start with a recording async driver and assert the call trace. Have its `inspect` return `{ kind: 'missing' }`. Have `set` record the received absolute path. The failing test should first identify missing constructors or scope forwarding.

```ts
const prefix = ['teams'];
const scoped = asyncTree(driver).at(prefix).at(['red']);
prefix[0] = 'wrong';
expect(calls).toEqual([]);
await scoped.set(['score'], leaf(3));
expect(calls).toEqual([['set', ['teams', 'red', 'score'], leaf(3)]]);
```

- [ ] Implement scopes by copying the prefix at construction, concatenating each relative path once, and forwarding the entire operation. Keep validation of absolute-root mutations at the driver boundary so `scoped.delete([])` works. An async-only driver can omit every sync method. Test a rejection and an iterator error reach the caller.
- [ ] Run `pnpm test --runInBand tests/tree/scope.spec.ts` and `pnpm exec tsc --noEmit -p tsconfig.json`. Commit the public types and scope behavior together.

## 2. Deliver a usable generic tree with a binary-leaf example

- [ ] Build the first acceptance fixture around a `memoryTree` factory in `src/tree/memory.ts`. Give it a root branch kind and a typed policy for branch inference. Internally store each branch's present children in a `Map<K, Node>`. Use Map key equality for this adapter. Ordinary generic writes use the branch kind the policy selects for missing parents. Expose `memoryTreeAsync` using the same engine, with async methods and an async key iterator. Generic memory stores can retain opaque leaf values by reference; document that domain-specific copying is a separate decision from JSON snapshot isolation.

```ts
const files = memoryTree<string, Uint8Array, 'directory'>({
  rootKind: 'directory', parentKind: () => 'directory',
});
files.set(['icons', 'logo'], leaf(Uint8Array.of(12, 34)));
const icons = files.at(['icons']);
expect(icons.inspect([])).toEqual({ kind: 'branch', branchKind: 'directory' });
expect([...icons.keys([])]).toEqual(['logo']);
expect(icons.inspect(['logo'])).toEqual({ kind: 'leaf', value: Uint8Array.of(12, 34) });
```

- [ ] Test branch replacement with an explicit empty branch, deletion of a whole subtree, a live scope through deletion and recreation, a symbol key, and a stored `undefined` leaf. Test invalid duplicate keys in a branch input. In the binary fixture use a recording driver or instrument the leaf reads to prove listing and inspecting the directory never reads either child's payload.
- [ ] Implement replacement with a staged update. Build and validate the replacement and any missing ancestors before swapping the affected branch into the root. A partially invalid subtree must leave the previous tree intact. Preserve child branches and siblings outside the edited path. Use this engine for JSON memory too; allow its policy to validate keys, choose intermediate kinds, compute updated branch metadata on insertion, and optionally allocate a child key. Keep those hooks internal until a second concrete consumer needs the same policy API.
- [ ] Run `pnpm test --runInBand tests/tree` and the independent type check. Check the sync and async examples can narrow a leaf using `kind` alone. Commit the generic memory backend.

## 3. Specify lossless conversion and path rules for JSON

- [ ] In `src/json/types.ts`, reuse the JSON value and primitive types from the existing package. Introduce `JsonKey = string | number` and `JsonBranch = { type: 'object' } | { type: 'array'; length: number }`. Recording length separately from present indexes preserves empty and trailing slots. Define `JsonOptions` with optional `initial` (object or array) and `onScalar` (`'replace' | 'error'`). Factor conversion into `encodeJson(value)` returning `Input<JsonKey, JsonPrimitive, JsonBranch>` and `decodeJson(node)` returning `JsonValue`.
- [ ] Write the sparse round-trip test before the codec. Include a stored null, an explicit empty array, an absent object key, and nested object inputs mutated after a write.

```ts
const value = new Array<JsonValue>(4);
value[1] = null;
const copy = decodeJson(encodeJson(value));
expect(copy).toStrictEqual(value);
expect(copy).not.toBe(value);
expect(Object.prototype.hasOwnProperty.call(copy, 0)).toBe(false);
expect(Object.prototype.hasOwnProperty.call(copy, 1)).toBe(true);
```

- [ ] Encode plain object own properties and present array indexes. Allocate arrays at their declared length before decoding children. Reconstruct object properties as own data properties, including keys such as `constructor`, and verify literal dotted, slashed and empty keys. Reject cycles, explicit `undefined`, non-finite numbers and non-JSON objects before writing. Repeated references on different branches become independent values. Choose a single portable numeric rule for signed zero: normalize it to zero at the JSON boundary. Generic leaves retain the adapter's own value semantics.
- [ ] Define `src/json/policy.ts` as the shared source for key validation, parent choice, scalar behavior and allocation. Push to arrays at their current length; reject overflow at maximum length. When an object has canonical nonnegative decimal keys ("0" or digits starting with 1–9), return one plus the largest, or "0" for none. Compare numerically with arbitrary precision. Other string keys remain ordinary object properties. Object push may reuse a removed highest key; allocation guarantees uniqueness among present entries. Check `"9"`, `"10"`, `"01"`, and a key above `Number.MAX_SAFE_INTEGER`.
- [ ] Validate explicit JSON tree branch inputs too. An object has string keys; an array has a valid length and distinct numeric keys below that length. Reject malformed input atomically. Extending an existing array through a path set updates length to `max(length, index + 1)`. Deletion preserves it. Test both ways to reach each rule (ordinary JSON values and explicit tree nodes).
- [ ] Run `pnpm test --runInBand tests/json/codec.spec.ts tests/json/policy.spec.ts`. Commit the codec and shared rules when the sparse and allocation cases pass.

## 4. Ship both memory JSON stores and their shared contract

- [ ] Export `memoryJson(options?): SyncJsonStore` and `memoryJsonAsync(options?): AsyncJsonStore`. Both factories return ready-to-use views. Async refers to the operations; only a factory that opens an external resource needs to return a promise. The async surface is:

```ts
interface AsyncJsonStore {
  readonly tree: AsyncAllocatingTree<JsonKey, JsonPrimitive, JsonBranch>;
  at(path: Path<JsonKey>): AsyncJsonStore;
  get(path: Path<JsonKey>): Promise<JsonValue | undefined>;
  set(path: Path<JsonKey>, value: JsonValue): Promise<void>;
  delete(path: Path<JsonKey>): Promise<boolean>;
  push(path: Path<JsonKey>, value: JsonValue): Promise<JsonKey>;
}
```

- [ ] Implement JSON views in `src/json/store.ts` over a JSON-capable tree driver. In addition to absolute tree operations, the driver supplies `readSubtree(path)` returning a complete input node or `undefined`, synchronously or as a promise according to mode. It returns one consistent observation. `get` decodes it once. `store.tree.inspect` goes straight to the shallow operation. Encode a set or push once and send it as a single driver mutation. Pass the same prefix and policy to both surfaces. Errors thrown during async input conversion must reject the returned promise.
- [ ] In `tests/contracts/json.ts`, export a reusable `jsonContract(label, open)` that registers a fresh store per test. Its fixture accepts sync or async results and runs the same value assertions with `await`. Separately test sync return types, async rejection behavior, and iterator types directly. Register the contract twice in `tests/json/memory.spec.ts`. Include this cross-view case:

```ts
const user = store.at(['users', 'ada']);
await user.set(['preferences', 'theme'], 'dark');
await user.tree.set(['preferences', 'theme'], leaf('light'));
expect(await store.get(['users', 'ada', 'preferences', 'theme'])).toBe('light');
expect(await user.delete([])).toBe(true);
expect(await store.delete([])).toBe(false);
expect(await user.get([])).toBeUndefined();
```

- [ ] Register the full behavior table below. Each row names the assertions needed to qualify a JSON driver. Make test fixtures support an initial array root and the strict scalar option.

| Case | Assertions |
| --- | --- |
| Create and overwrite | Start with `{}`. Set `['b', 1, 'c']` and check the object, array, missing index 0, and stored leaf. Overwrite an existing branch with a scalar and back again. Check unaffected siblings. |
| Scalar policy | Write through a scalar using both modes. Check replacement by default. In strict mode, check the error path and compare the whole root before and after. Test a scalar at the push target too. |
| Keys and absence | Distinguish `"0"` on an object from index `0` on an array. Test fractional, negative and oversized indexes, literal keys, wrong-container access, reads below a leaf, missing deletion, null, and empty branches. |
| Sparse sequence | Set index 3 on an empty array, delete it and check length 4 with zero present keys. Push returns 4. Store a null at 1 and verify only 1 and 4 enumerate. |
| Object push | Create an object with keys "9", "10" and "label". Push returns "11". Root push to an empty object returns "0"; push to a missing child produces an array and returns 0. |
| Isolation | Mutate the initial value, a value supplied to set, a value supplied to push, and a result of get. Re-read and compare the stored subtree after each mutation. |
| Views and protection | Scope twice, set through one surface and inspect through the other. Replace an ancestor and reuse the old handle. Absolute root replacement fails, scope-root replacement succeeds, second delete returns false. |
| Read cost and iteration | Instrument the driver. A scoped inspect issues one shallow read, keys only enumerates the immediate children, and get issues one subtree read. Break early out of a key iterator. |

- [ ] Run `pnpm test --runInBand tests/json tests/tree tests/implementations` and `pnpm exec tsc --noEmit -p tsconfig.json`. Commit a working memory release candidate before moving to external storage.

## 5. Open a PostgreSQL root and implement consistent reads

- [ ] Add a real PostgreSQL fixture in `tests/postgres/fixture.ts`. Read `KVAS_TEST_DATABASE_URL`, explicitly targeted at a test database. Apply version 1 of the schema once and give each case a fresh root ID. Delete only fixture-owned roots in teardown and close the test pool. Set `test:postgres` to `jest --config jest.postgres.config.ts` and fail clearly when its URL is missing. Exclude `tests/postgres` in the existing Jest config; import its TypeScript transform and alias mappings into the new config, override the ignore pattern and restrict roots to the integration directory. Install compatible `pg` and typings as dev dependencies for real integration tests. Use a structural runtime interface exposing pool checkout, client query and release; include a compile fixture passing a real `pg.Pool` to the factory. This lets consumers who use only memory load the root without installing a database client.
- [ ] Implement `installPostgresSchema(pool): Promise<void>` separately from opening a root. Use fixed, qualified table names, a version record and transactional schema installation serialized by a migration lock. Reinstallation of version 1 is idempotent. An incompatible version produces an actionable error. Design the tables around these invariants:

| Relation | Fields and constraints |
| --- | --- |
| `kvas.roots` | One row per caller-supplied root ID, primary key `root_id`. This is the stable write-lock target. |
| `kvas.nodes` | Identity `id`, `root_id`, optional `parent_id` and `segment`, node tag, scalar payload or array length. Root deletion cascades. Enforce same-root parent references and cascading subtree deletion with a composite foreign key on `(root_id, parent_id)`. |
| Root and child identity | Unique root node per root via a partial unique index. Root nodes have no parent or segment; children have both. Use a child lookup index by root and parent. Use exact segment equality, and guarantee one child per parent/key within the root write lock. |
| Payloads | Object nodes have neither payload nor length. Array nodes store length as a nonnegative bigint up to 4294967295. Leaf nodes store a serialized scalar, including literal JSON null. Distinguish it from SQL NULL. |

  Use `JSON.stringify(segment)` as the reversible segment representation so number 0 differs from string "0". Store that representation as text with deterministic bytewise comparison. Escaped control characters remain representable. Store scalar JSON text as data and parse it only for a requested leaf. Record key absence as the absence of a child row. Store array length independently. Use bounded index columns (e.g. root/parent/node ID) for pagination; if indexing arbitrary text by digest for lookup speed, always check the full segment for equality too.
- [ ] Build the internal `openPostgresReader(pool, rootId, options?)` used by the public factory in step 6. It returns a promise for a driver exposing `inspect`, `keys` and `readSubtree` bound to that root. The first successful opener inserts a roots row and its complete initial object/array in one transaction. Competing opens wait and reuse the winner's root. On reopen, `initial` is create-only. `onScalar` belongs to the handle. Initial population uses the same validated input representation as subsequent writes. Test an initial sparse array, a second opener with a different seed, and two roots carrying the same key with different values.
- [ ] Implement absolute `inspect`, `keys` and `readSubtree` in `src/postgres/read.ts`. Traverse indexed parent/segment edges while preserving the first incompatible segment for error reporting. Inspect reads the addressed node's tag and relevant metadata/value; it never fetches descendant payloads. Fetch a subtree through a recursive query bounded to the selected node. When a read spans statements, keep path resolution and payload retrieval in one read-only repeatable-read transaction on a checked-out client. Decode large database IDs without lossy conversion to JS numbers.
- [ ] Page `keys` over immediate children with an indexed cursor such as `id > lastId ORDER BY id LIMIT pageSize`. Hold a consistent read view during enumeration. Acquire its client on first iteration and release on exhaustion, early return or error via `finally`. Validate that enumerating a scalar rejects and enumerating a missing path is empty. A small page size in tests forces at least two fetches. Verify the client returns to a size-one pool after `break`.

```ts
const reader = await openPostgresReader(pool, id, { initial: { a: [null], large: {} } });
expect(await reader.inspect(['a'])).toEqual({
  kind: 'branch', branchKind: { type: 'array', length: 1 },
});
const reopened = await openPostgresReader(pool, id, { initial: { wrong: 1 } });
expect(await reopened.readSubtree(['a'])).toEqual(encodeJson([null]));
```

- [ ] Verify read query traces project the immediate children or selected node as applicable, including a branch with a large payload below it. Run `pnpm run test:postgres --runInBand tests/postgres/read.spec.ts`. Commit schema, open and read behavior together. Consult the primary references for client ownership and snapshot lifetime. [node-postgres transactions](https://node-postgres.com/features/transactions) · [PostgreSQL isolation](https://www.postgresql.org/docs/current/transaction-iso.html)

## 6. Make every PostgreSQL JSON mutation one transaction

- [ ] Implement `src/postgres/write.ts` and export `openPostgresJson(pool, rootId: string, options?: JsonOptions): Promise<AsyncJsonStore>`. Combine the step 5 reader, the transaction writer and the same JSON view used by memory. An operation receives the absolute path, operation kind, validated replacement node when applicable, and handle policy. Check out one client per operation. Begin at READ COMMITTED, lock the existing root row, then resolve the current path and apply the mutation. Always acquire the lock before reading the state used for a mutation. This intentionally serializes writes to a single root and lets different roots progress independently.

```sql
BEGIN;
SELECT root_id FROM kvas.roots WHERE root_id = $1 FOR UPDATE;
-- Resolve the path and apply one mutation on this client.
COMMIT;
```

- [ ] Within the lock, reuse the JSON rules from step 3. For set, resolve the parent, create missing nodes, replace blocking scalars according to policy, replace the target subtree, and adjust any affected array lengths. For delete, test existence, delete the addressed subtree, and retain the parent's array length. For push, resolve the collection, choose its new key under the lock, insert the node and update metadata. Parameterize root IDs, segments and values. A SQL or policy error rolls back every part of the mutation. Release the client in all cases and discard a broken connection. Surface an unknown commit outcome; blindly replaying a push after a connection loss can insert a second value.
- [ ] Register the step 4 contract in `tests/postgres/contract.spec.ts`. Extend it with reopen checks after writes, deletes, and pushes. Verify initial values and JSON snapshots respect the same detachment and sparse-array semantics as memory. Exercise raw writes through `store.tree` against these invariants as well.

```ts
await store.set(['q', 3], null);
await store.delete(['q', 3]);
const again = await openPostgresJson(pool, id);
const q = await again.get(['q']);
expect(q).toStrictEqual(new Array(4));
expect(await again.push(['q'], 'saved')).toBe(4);
```

- [ ] Run `pnpm run test:postgres --runInBand`, `pnpm exec tsc --noEmit -p tsconfig.json` and the memory suite. Commit the writable PostgreSQL adapter after both surfaces pass against the same persistent root. [PostgreSQL row locks](https://www.postgresql.org/docs/current/explicit-locking.html)

## 7. Prove contention, rollback, and consistent snapshots

- [ ] In `tests/postgres/atomicity.spec.ts` use independent connections to one test root. Make contention deterministic: in a test client, hold the target root lock, start two public operations on other clients, observe that both have reached the lock using the fixture's query hooks, then release the blocker. Set a bounded test timeout and release the blocker in `finally`. Use a pool size of at least three. Test two sibling writes starting from a missing parent:

```ts
await Promise.all([
  left.set(['new', 'a'], 1),
  right.set(['new', 'b'], 2),
]);
expect(await left.get(['new'])).toEqual({ a: 1, b: 2 });
```

- [ ] Repeat with concurrent array pushes and object pushes. Assert distinct returned keys, then read each value at its own returned key. Test conflicting ancestor replacement and descendant set; the committed result must match one of the two serial orders. Lock root A and verify a write to root B completes while A remains locked.
- [ ] Induce a database error after an intermediate parent has been inserted, using a test client wrapper that throws on the next child insert within that transaction. Verify the outer handler rolls back, a fresh connection sees the entire previous root, and the pool admits a subsequent successful write. Also test strict scalar conflict with an unchanged root.
- [ ] Overlap a subtree read with an atomic replacement of a multi-leaf subtree. Coordinate the reader between path resolution and data retrieval; require a complete old or new snapshot. Force concurrent root creation, check exactly one root node exists, and check both callers see one complete seed. Run the shared JSON suite against a freshly opened handle after the races.
- [ ] Run `pnpm run test:postgres --runInBand tests/postgres/atomicity.spec.ts`, followed by the full PostgreSQL suite. Keep the contention assertions based on returned values and committed data. Commit the concurrency evidence and any fixes as one reviewable change.

## 8. Ship the two consumer programs and verify the package

- [ ] Write `examples/preferences.ts` as a function accepting only `AsyncJsonStore`. Use the same function against `memoryJsonAsync()` and `await openPostgresJson(pool, id)`. It should write a nested preference, push a draft, edit the draft by its returned key and resolve the user's snapshot. Check both runs produce the same value. Run the binary program independently using `memoryTreeAsync<string, Uint8Array, 'directory'>`; list two assets, read one file, and assert the sibling's payload was never requested. Compile both programs with the repository's strict settings and import only public symbols in consumer examples.

```ts
export async function editPreferences(store: AsyncJsonStore) {
  const user = store.at(['users', 'ada']);
  await user.set(['preferences', 'theme'], 'dark');
  const key = await user.push(['drafts'], { title: 'First draft' });
  await user.set(['drafts', key, 'title'], 'Ready for review');
  return user.get([]);
}
```

- [ ] Update `README.md` with the two examples, the full-path driver example from step 1, root/scoped behavior, sparse arrays, scalar policy, and inspect/keys/get costs. Explain pool ownership, schema installation, root-lock granularity and the one-root atomicity guarantee. Provide a migration table:

| Existing call | New call | Caller-visible detail |
| --- | --- | --- |
| `ds.getJSO(p).prop.value` | `store.get(p)` | Detached snapshot, undefined on absence. |
| `ds.get(p).prop` | `store.tree.inspect(p)` | Narrow with `kind`; use `at(p)` to keep navigating. |
| `ds.setJSO(p, v)` | `store.set(p, v)` | Returns void. |
| `ds.pushJSO(p, v).key` | `store.push(p, v)` | Returns the key directly. |
| `ds.delete(p).found` | `store.delete(p)` | Returns a definite boolean. |
| `.sync()` / `.promise()` on operations | Choose a sync or async tree/store at creation | An async-only adapter never needs to implement sync operations. |

- [ ] Align distributable JS and declaration entry points with the actual compiler output. Prefer packing from the repository root with `main: "./dist/index.js"`, `types: "./dist/index.d.ts"` and a files list for built artifacts and README. Adjust the existing staging/publish scripts to consume this same layout; retain any documented legacy imports and the two exported namespaces. Check runtime and declaration alias rewrites. Include examples in the type-check project while keeping them outside the library build.
- [ ] Add `scripts/check-package.cjs`. Build, run `npm pack --pack-destination <temporary-directory>`, then install that tarball in a fresh temporary consumer without repo path aliases. Require the package root, exercise the legacy sync factory and new memory store, and compile imports of the generic types and async store using the repository's pinned compiler against the installed package. Verify a memory-only install can load the root without the `pg` runtime. Never run the publish script for this gate.
- [ ] Run `pnpm test --runInBand`, `pnpm run test:postgres --runInBand` against a real database, `pnpm exec tsc --noEmit -p tsconfig.json`, `pnpm run build`, and `node scripts/check-package.cjs`. Document the test database setup next to these commands. Commit examples, migration guidance and distribution checks. Ship when all five gates pass from a clean checkout.

## Review checkpoints

1. **After step 2**, a library author can implement and use a custom tree with binary leaves, narrow a lookup, and enumerate one level. The generic API also works for adapters that only read.
2. **After step 4**, both memory modes satisfy the public contract. Use the README's mixed path, the sparse-array example and the binary program to review ergonomics before freezing method names.
3. **After step 7**, independent PostgreSQL clients demonstrate durable, atomic updates and consistent reads. Record the database version and test commands with the review.
4. **After step 8**, verify the installable tarball from a consumer's perspective. A successful in-repo import cannot establish package entry-point compatibility.

PostgreSQL is the persistent release target selected for this plan. DynamoDB and filesystem adapters can reuse the contract suite after the two release programs pass. The first release has no dependency on additional adapters, schema validators, cross-root transactions or a generic sync/async proxy.
