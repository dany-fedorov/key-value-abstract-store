import { openPostgresJson } from '../../src';
import { jsonContract } from '../contracts/json';
import { postgresFixture } from './fixture';

const { pool, rootId } = postgresFixture();
jsonContract('PostgreSQL', (options) =>
  openPostgresJson(pool, rootId(), options),
);
