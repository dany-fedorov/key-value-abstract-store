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
  fs.copyFileSync(path.join(root, 'README.md'), path.join(dist, 'README.md'));
  fs.writeFileSync(
    path.join(dist, 'package.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}
