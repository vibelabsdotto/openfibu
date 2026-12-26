import { sql, type SQL } from 'drizzle-orm';

/** SQL: is the booking part of the acquisition of the asset? */
export const isAcquisitionSql = (asset: string, booking: SQL): SQL => {
  const a = sql.raw(asset);
  return sql`(${a}.booking_id=${booking} or jsonb_exists(${a}.plan_snapshot->0->'extra_booking_ids',(${booking})::text))`;
};
