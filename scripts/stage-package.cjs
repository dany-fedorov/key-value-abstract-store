const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
if (process.argv[2] === 'clean') {
  fs.rmSync(dist, { recursive: true, force: true });
} else {
  const {
    name,
    version,
    description,
    repository,
    publishConfig,
    keywords,
    author,
    license,
  } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const manifest = {
    name,
    version,
    description,
    repository,
    publishConfig,
    keywords,
    author,
    license,
    main: './index.js',
    types: './index.d.ts',
    browser: {
      './implementations/file_node-fs_whole-tree-as-json-text/index.js': false,
      './implementations/dynamodb_aws-sdk_whole-tree-as-json-text/index.js': false,
    },
    files: ['**/*.js', '**/*.d.ts', 'README.md'],
  };
  // Preserve deep imports from 0.2.1 after moving adapters into ID directories.
  const previousImplementationPaths = {
    'memory/json': 'memory_js_map-per-branch/json',
    'memory/tree': 'memory_js_map-per-branch/tree',
    'file/adapter': 'file_node-fs_whole-tree-as-json-text/index',
    'sqlite/adapter': 'sqlite_node-sqlite_whole-tree-as-json-text/index',
    'dynamo/adapter': 'dynamodb_aws-sdk_whole-tree-as-json-text/index',
    'postgres/adapter': 'postgres_pg_row-per-node/index',
    'postgres/postgresjs': 'postgres_postgresjs_row-per-node/index',
    'postgres/jsonb-document': 'postgres_pg_document-in-jsonb-column/index',
    'postgres/jsonb-document-codec':
      'postgres_pg_document-in-jsonb-column/codec',
    'postgres/mapped-columns': 'postgres_pg_paths-mapped-to-columns/index',
  };
  const implementations = path.join(dist, 'implementations');
  for (const [previous, current] of Object.entries(
    previousImplementationPaths,
  )) {
    const oldPath = path.join(implementations, previous);
    const newPath = path.join(implementations, current);
    let relative = path
      .relative(path.dirname(oldPath), newPath)
      .split(path.sep)
      .join('/');
    if (!relative.startsWith('.')) relative = './' + relative;
    fs.mkdirSync(path.dirname(oldPath), { recursive: true });
    fs.writeFileSync(
      oldPath + '.js',
      'module.exports = require(' + JSON.stringify(relative) + ');\n',
    );
    fs.writeFileSync(
      oldPath + '.d.ts',
      'export * from ' + JSON.stringify(relative) + ';\n',
    );
  }
  fs.copyFileSync(path.join(root, 'README.md'), path.join(dist, 'README.md'));
  fs.writeFileSync(
    path.join(dist, 'package.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}
