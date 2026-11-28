# KVAS

KVAS is a TypeScript library for nested, path-based data. Use a JSON store to work with JavaScript objects and arrays in memory or PostgreSQL. Use a generic tree for your own key types, branch kinds and leaf values.

## JSON stores

```ts
import { memoryJsonAsync } from 'key-value-abstract-store';
import type { AsyncJsonStore } from 'key-value-abstract-store';

async function editPreferences(store: AsyncJsonStore) {
  const user = store.at(['users', 'ada']);
  await user.set(['preferences', 'theme'], 'dark');

  const key = await user.push(['drafts'], { title: 'First draft' });
  await user.set(['drafts', key, 'title'], 'Ready for review');
  return user.get([]);
}

await editPreferences(memoryJsonAsync());
```

Use `memoryJson()` for synchronous calls. Both memory factories return a ready-to-use store. All paths are arrays of literal segments. Strings select object keys, including strings like `"0"` and `"a.b"`. Numbers select array indexes. Writing a missing path creates the required parents. A scalar in the way is replaced by default. Set `onScalar: 'error'` when opening the store to reject that write. A segment incompatible with an existing object or array raises `TreePathError`.

An empty path addresses the current view. `at(path)` creates a live view without reading or creating data. The absolute root can be read and pushed to, rejects replacement, and returns false from deletion. A scoped root can be replaced or deleted.

`get` returns a detached subtree, with `undefined` for absence. Array deletions leave holes without shifting later indexes. Holes read as `undefined`, and stored `null` reads as `null`. Array pushes return the previous length. Object pushes return a decimal string one greater than the largest present canonical decimal key, starting at `"0"`. Pushing to a missing collection creates an array.

For shallow access, use `store.tree.inspect(path)` or iterate `store.tree.keys(path)`. Inspection of a branch reads its kind and metadata. Key iteration visits the immediate children. `get(path)` materializes all values below the selected node.

## Generic trees

```ts
import { leaf, memoryTreeAsync } from 'key-value-abstract-store';

const tree = memoryTreeAsync<string, Uint8Array, 'directory'>({
  rootKind: 'directory',
  parentKind: () => 'directory',
});
await tree.set(['assets', 'logo'], leaf(Uint8Array.of(1, 2)));
await tree.set(['assets', 'banner'], leaf(Uint8Array.of(3, 4)));

const assets = tree.at(['assets']);
for await (const name of assets.keys([])) console.log(name);
const logo = await assets.inspect(['logo']);
if (logo.kind === 'leaf') console.log(logo.value.byteLength);
```

`inspect` distinguishes missing nodes, leaves, and branches. Use `branch(kind, entries)` to replace a subtree, including an empty branch. Generic memory trees retain opaque leaf values by reference. Use `memoryTree` for synchronous operations and ordinary iterables.

Adapters implement methods that receive complete root-relative paths. Pass the driver to `syncTree` or `asyncTree` to get composable views. Providing `inspect` and `keys` exposes a read-only tree. Providing `set` and `delete` adds writes. A writable adapter can also expose `push` when it supports key allocation.

```ts
import { asyncTree } from 'key-value-abstract-store';

const tree = asyncTree({
  async inspect(path: readonly string[]) {
    return { kind: 'leaf', value: path.join('/') } as const;
  },
  async *keys(_path: readonly string[]) {},
});
await tree.at(['assets']).inspect(['logo']); // { kind: 'leaf', value: 'assets/logo' }
```

## PostgreSQL

```ts
import { Pool } from 'pg';
import { installPostgresSchema, openPostgresJson } from 'key-value-abstract-store';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  // Run schema installation with a role that can create the kvas schema.
  await installPostgresSchema(pool);
  const store = await openPostgresJson(pool, 'app-preferences');
  await editPreferences(store);
} finally {
  await pool.end();
}
```

Install `pg` in the application using PostgreSQL. The application owns the pool, its connection settings and teardown. Run schema installation before opening roots. It is idempotent on the current schema version. Each root ID identifies one persisted document and can use up to 1,024 bytes when JSON-encoded. The `initial` option seeds a new root only, and `onScalar` applies to each opened handle.

Each write commits atomically within one root. Writes to that root wait on the same row lock. Other roots can write independently. Multi-query reads use one snapshot. Iterating keys keeps a checked-out connection until the iterator finishes or is closed. Use `for await` or call `return()` when stopping an iterator manually. If a connection fails during commit, a write can reject with `PostgresCommitError`. Check the stored state before retrying, especially after a push.

## Migrating from 0.1

The `core` and `inMemoryJson` namespaces and legacy deep imports remain available.

| Existing call | New call | Behavior |
| --- | --- | --- |
| `ds.getJSO(p).prop.value` | `store.get(p)` | Returns a detached snapshot or `undefined`. |
| `ds.get(p).prop` | `store.tree.inspect(p)` | Narrow by `kind`, then use `at(p)` to continue navigating. |
| `ds.setJSO(p, v)` | `store.set(p, v)` | Returns void. |
| `ds.pushJSO(p, v).key` | `store.push(p, v)` | Returns the key directly. |
| `ds.delete(p).found` | `store.delete(p)` | Returns a boolean. |
| `.sync()` or `.promise()` | Choose a sync or async factory | The selected mode applies to all operations. |

## Development and release

Use pnpm 7 with the checked-in lockfile. Point the PostgreSQL suite at a disposable database using a role that can create the schema.

```sh
pnpm install --frozen-lockfile
pnpm run test --runInBand
KVAS_TEST_DATABASE_URL=postgresql://localhost/kvas_test pnpm run test:postgres --runInBand
pnpm exec tsc --noEmit -p tsconfig.json
pnpm run build
node scripts/check-package.cjs
```

The build stages a publishable package in `dist`. Its layout preserves the existing deep imports. After verification, run `npm publish ./dist` from the checkout to publish the staged package.
