const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'kvas-consumer-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 */
function run(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      npm_config_cache: path.join(consumer, '.npm-cache'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

try {
  run(npm, ['run', 'build'], root);
  /** @type {{ filename: string, files: { path: string }[] }[]} */
  const entries = JSON.parse(
    run(
      npm,
      ['pack', './dist', '--offline', '--json', '--pack-destination', consumer],
      root,
    ),
  );
  const [packed] = entries;
  assert.ok(packed);
  assert.ok(packed.files.some(({ path: file }) => file === 'index.d.ts'));
  assert.ok(!packed.files.some(({ path: file }) => file.includes('/tests/')));
  fs.writeFileSync(path.join(consumer, 'package.json'), '{"private":true}');
  run(
    npm,
    [
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      path.join(consumer, packed.filename),
    ],
    consumer,
  );

  const { createRequire } = require('node:module');
  const fromConsumer = createRequire(path.join(consumer, 'package.json'));
  const installedManifest = fromConsumer.resolve(
    'key-value-abstract-store/package.json',
  );
  const readme = fs.readFileSync(
    path.join(path.dirname(installedManifest), 'README.md'),
    'utf8',
  );
  const quickstart = /^```ts\r?\n([\s\S]*?)\r?\n```/m.exec(readme);
  assert.ok(
    quickstart?.[1],
    'Expected a TypeScript quickstart in the packaged README',
  );
  fs.writeFileSync(path.join(consumer, 'quickstart.mts'), quickstart[1]);
  run(
    process.execPath,
    [
      path.join(root, 'node_modules/typescript/bin/tsc'),
      '--strict',
      '--exactOptionalPropertyTypes',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      'quickstart.mts',
    ],
    consumer,
  );
  assert.equal(
    run(process.execPath, ['quickstart.mjs'], consumer).trim(),
    "{ theme: 'dark' }",
  );
  const pkg = fromConsumer('key-value-abstract-store');
  const legacy = fromConsumer(
    'key-value-abstract-store/implementations/in-memory-json',
  );
  assert.equal(
    legacy.KvasInMemoryJsonDataSource,
    pkg.inMemoryJson.KvasInMemoryJsonDataSource,
  );
  assert.equal(
    fromConsumer('key-value-abstract-store/index.js').memoryJson,
    pkg.memoryJson,
  );
  for (const id of Object.keys(pkg.storageAdapters)) {
    assert.ok(
      packed.files.some(
        ({ path: file }) => file === 'implementations/' + id + '/index.js',
      ),
      'Expected an implementation directory matching the adapter ID ' + id,
    );
    assert.ok(
      Object.keys(
        fromConsumer('key-value-abstract-store/implementations/' + id),
      ).length > 0,
    );
  }
  const previousJsonbPath = fromConsumer(
    'key-value-abstract-store/implementations/postgres/jsonb-document',
  );
  assert.equal(
    previousJsonbPath.openPostgresJsonbDocument,
    pkg.openPostgresJsonbDocument,
  );
  const memoryAdapter = pkg.storageAdapters['memory_js_map-per-branch'];
  assert.equal(memoryAdapter.format, 'map-per-branch');
  assert.deepEqual(memoryAdapter.open({ seedIfMissing: [1] }).readSnapshot(), [
    1,
  ]);
  assert.equal(
    fromConsumer('key-value-abstract-store/json/memory').createMemoryJsonStore,
    pkg.createMemoryJsonStore,
  );
  const legacyStore = legacy.KvasInMemoryJsonDataSource.createSyncDataSource();
  legacyStore.setJSO(['legacy'], 7);
  assert.equal(legacyStore.getJSO(['legacy']).prop.value, 7);
  const store = pkg.memoryJson();
  store.set(['a', 1], null);
  assert.deepEqual(store.get([]), { a: [, null] });
  const named = pkg.createMemoryJsonStore({ seedIfMissing: { title: 'keep' } });
  assert.throws(() => named.set(['title', 'child'], true), {
    reason: 'blocked-by-scalar',
  });
  assert.deepEqual(named.viewAt(['title']).readSnapshot(), 'keep');
  for (const factory of [
    'openFileJson',
    'openSqliteJson',
    'openDynamoJson',
    'openOrCreateFileJsonStore',
    'openOrCreateSqliteJsonStore',
    'openOrCreatePostgresJsonStore',
    'openOrCreateDynamoDbJsonStore',
  ]) {
    assert.equal(typeof pkg[factory], 'function');
  }
  assert.throws(() => fromConsumer.resolve('postgres'), {
    code: 'MODULE_NOT_FOUND',
  });
  assert.throws(() => fromConsumer.resolve('pg'), { code: 'MODULE_NOT_FOUND' });
  assert.throws(() => fromConsumer.resolve('@aws-sdk/client-dynamodb'), {
    code: 'MODULE_NOT_FOUND',
  });

  fs.writeFileSync(
    path.join(consumer, 'consumer.ts'),
    [
      "import { memoryJsonAsync, memoryTree, leaf } from 'key-value-abstract-store';",
      "import type { AsyncJsonStore, SyncTree } from 'key-value-abstract-store';",
      "import { openFileJson, openSqliteJson, openDynamoJson } from 'key-value-abstract-store';",
      "import { createAsyncMemoryJsonStore, createMemoryTree } from 'key-value-abstract-store';",
      "import type { AsyncJsonStoreView, SyncWritableTree } from 'key-value-abstract-store';",
      "import { defineStorageAdapter, storageAdapters } from 'key-value-abstract-store';",
      "import type { StorageAdapter } from 'key-value-abstract-store';",
      "const adapter: StorageAdapter<{}, AsyncJsonStoreView> = defineStorageAdapter({ backend: 'test', client: 'js', format: 'map-per-branch', open: createAsyncMemoryJsonStore });",
      'void adapter.open({}).readSnapshot();',
      "void storageAdapters['memory_js_map-per-branch'].open().readSnapshot();",
      "import { createSyncJsonStoreFromDriver, createAsyncJsonStoreFromDriver } from 'key-value-abstract-store';",
      "import type { SyncJsonDriver, AsyncJsonDriver } from 'key-value-abstract-store';",
      'declare const syncDriver: SyncJsonDriver, asyncDriver: AsyncJsonDriver;',
      "void createSyncJsonStoreFromDriver(syncDriver).viewAt(['a']).readSnapshot();",
      'void createAsyncJsonStoreFromDriver(asyncDriver).tree.childKeys();',
      "const binary = defineStorageAdapter({backend:'memory', client:'js', format:'map-per-branch', open: createMemoryTree});",
      "binary.open<string, Uint8Array, 'dir'>({rootBranchMetadata:'dir', metadataForImplicitBranch:()=>'dir'}).set(['file'], leaf(new Uint8Array(1)));",
      "import { KvasMap } from 'key-value-abstract-store/core';",
      'const store: AsyncJsonStore = memoryJsonAsync();',
      "const tree: SyncTree<symbol, Uint8Array, 'directory'> = memoryTree({ rootKind: 'directory', parentKind: () => 'directory' });",
      'tree.set([Symbol()], leaf(Uint8Array.of(1)));',
      'void store.get([]);',
      'void KvasMap;',
      'void [openFileJson, openSqliteJson, openDynamoJson];',
      'const named: AsyncJsonStoreView = createAsyncMemoryJsonStore({ seedIfMissing: { a: [1] } as const });',
      "void named.viewAt(['a']).insertChildWithGeneratedKey([], 2);",
      "const namedTree: SyncWritableTree<string, Uint8Array, 'directory'> = createMemoryTree({ rootBranchMetadata: 'directory', metadataForImplicitBranch: () => 'directory' });",
      "namedTree.viewAt(['folder']).set(['file'], leaf(Uint8Array.of(5)));",
    ].join('\n'),
  );
  run(
    process.execPath,
    [
      path.join(root, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--target',
      'es2020',
      '--module',
      'commonjs',
      'consumer.ts',
    ],
    consumer,
  );
  console.log(`Installed and verified ${packed.filename}`);
  if (process.argv.includes('--publish')) {
    execFileSync(
      npm,
      [
        'publish',
        path.join(consumer, packed.filename),
        '--registry=https://registry.npmjs.org/',
        '--access',
        'public',
        '--tag',
        'latest',
      ],
      { cwd: root, stdio: 'inherit' },
    );
  }
} catch (error) {
  if (error && typeof error === 'object' && 'stdout' in error) {
    const { stdout } = /** @type {{ stdout?: string }} */ (error);
    if (stdout) process.stderr.write(stdout);
  }
  throw error;
} finally {
  fs.rmSync(consumer, { recursive: true, force: true });
}
