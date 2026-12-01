import { JsonStoreLimitError } from '../../json/limits';
import type { PostgresQueries } from './session';

// Length and an ASCII prefix sort arbitrary-precision decimal strings while
// keeping index entries bounded for long valid property names.
export const decimalPattern = `'^"(0|[1-9][0-9]*)"$'`;
export const decimalPredicate = `segment ~ ${decimalPattern}`;
export const decimalOrder =
  'octet_length(segment) DESC, left(segment, 128) COLLATE "C" DESC';

export async function maximumDecimalKey(
  client: PostgresQueries,
  rootId: string,
  parentId: string,
  maxBytes: number,
): Promise<string | undefined> {
  const { rows } = await client.query(
    `
    WITH cached AS (
      SELECT segment FROM kvas.long_decimal_maxima WHERE root_id=$1 AND parent_id=$2
    ), largest_prefix AS (
      SELECT octet_length(segment) AS size, left(segment,128) COLLATE "C" AS prefix
      FROM kvas.nodes WHERE root_id=$1 AND parent_id=$2 AND ${decimalPredicate}
        AND NOT EXISTS (SELECT 1 FROM cached)
      ORDER BY ${decimalOrder} LIMIT 1
    ), resolved AS (
      SELECT size, CASE WHEN size <= $3::bigint + 2 THEN
        CASE WHEN size <= 128 THEN prefix ELSE (
          SELECT max(segment COLLATE "C") FROM kvas.nodes
          WHERE root_id=$1 AND parent_id=$2 AND ${decimalPredicate}
            AND octet_length(segment)=largest_prefix.size AND left(segment,128) COLLATE "C"=largest_prefix.prefix
        ) END END AS segment FROM largest_prefix
    ), remembered AS (
      INSERT INTO kvas.long_decimal_maxima (root_id,parent_id,segment)
      SELECT $1,$2,segment FROM resolved WHERE size > 128 AND segment IS NOT NULL
      ON CONFLICT (parent_id) DO NOTHING
    )
    SELECT segment FROM resolved
    UNION ALL
    SELECT CASE WHEN octet_length(segment) <= $3::bigint + 2 THEN segment END FROM cached
  `,
    [rootId, parentId, maxBytes],
  );
  const row = rows[0];
  if (!row) return undefined;
  if (row['segment'] === null)
    throw new JsonStoreLimitError('maxBytes', maxBytes);
  return JSON.parse(row['segment'] as string) as string;
}
