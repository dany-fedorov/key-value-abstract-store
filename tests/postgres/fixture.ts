import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { installPostgresSchema } from '../../src/implementations/postgres/schema';

export function postgresFixture() {
  const connectionString = process.env['KVAS_TEST_DATABASE_URL'];
  if (!connectionString) {
    throw new Error(
      'Set KVAS_TEST_DATABASE_URL to a dedicated PostgreSQL test database',
    );
  }
  const pool = new Pool({ connectionString, max: 5 });
  const roots: string[] = [];

  beforeAll(() => installPostgresSchema(pool));
  afterEach(async () => {
    if (roots.length) {
      await pool.query(
        'DELETE FROM kvas.roots WHERE root_id = ANY($1::text[])',
        [roots.map((id) => JSON.stringify(id))],
      );
      roots.length = 0;
    }
  });
  afterAll(() => pool.end());

  return {
    pool,
    rootId(id: string = randomUUID()) {
      roots.push(id);
      return id;
    },
  };
}
