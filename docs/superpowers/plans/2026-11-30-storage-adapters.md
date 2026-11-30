# Pluggable storage adapters

An adapter exposes its backend, client, format, and typed open function. KVAS derives the public ID by joining the three names with underscores. Existing entry points and persisted data stay compatible. Application code depends on the tree or JSON view it needs.

1. Test custom adapter registration, catalog discovery, format ID validation, and public JSON driver and whole-tree snapshot extension points. Group concrete code under implementations and keep previous import paths working.
2. Open existing memory, file, SQLite, DynamoDB and PostgreSQL stores through typed catalog entries. Exercise document portability between snapshot backends and retain browser bundling.
3. Add a PostgreSQL JSONB layout. Verify native SQL reads, sparse data, validation, and atomic writes against a live database.
4. Map declared paths to scalar columns in an existing PostgreSQL row. Test quoted names, SQL NULL, missing rows, and atomic updates. Expose only the supported operations.
5. Reuse PostgreSQL node tables through the Postgres.js client. Verify interoperability with pg and connection lifecycle behavior.
6. Document opening built-ins, writing an adapter, formats, and limits. Run the default and integration suites, type checks, build, browser smoke test, and installed tarball checks.
