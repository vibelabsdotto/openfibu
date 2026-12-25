import { sql, type SQL } from 'drizzle-orm';

const ids = (column: SQL) =>
  sql`coalesce(jsonb_path_query_array(${column},'$.** ? (@ like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")'),'[]'::jsonb)`;

/** Every record ID an audit row names in its images. `audit_events_mentions_idx`
 * holds exactly this expression, so a query has to use it unchanged. */
export const auditMentions = (before: SQL, after: SQL) =>
  sql`(${ids(before)} || ${ids(after)})`;
