import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { type DbExecutor, writeAudit } from '../common/audit';
import { tenantId } from '../common/tenant';
import type { Sphere } from './rules';

/** Sets, changes or clears the sphere of one booking. */
export async function writeSphere(
  tx: DbExecutor,
  bookingId: string,
  sphere: Sphere | null,
  before: Sphere | null,
  actor: string,
) {
  if (sphere)
    await tx.execute(
      sql`insert into booking_spheres (tenant_id, booking_id, sphere, assigned_by)
        values (${tenantId()}, ${bookingId}, ${sphere}, ${actor})
        on conflict (tenant_id, booking_id) do update
        set sphere = excluded.sphere, assigned_by = excluded.assigned_by,
          assigned_at = clock_timestamp()`,
    );
  else
    await tx.execute(
      sql`delete from booking_spheres where tenant_id = ${tenantId()} and booking_id = ${bookingId}`,
    );
  await writeAudit(tx, {
    actor,
    action: 'booking_sphere.assign',
    entity: 'booking_sphere',
    entityId: bookingId,
    before: { sphere: before },
    after: { sphere },
  });
}

export const charitableRequired = () =>
  new ConflictException({
    error: 'charitable_required',
    message:
      'Das gibt es nur für gemeinnützige Organisationen. Schalte „gemeinnützig“ in den Einstellungen ein.',
  });

/** Sphere of a new booking, in the transaction that creates it. */
export async function writeInitialSphere(
  tx: DbExecutor,
  bookingId: string,
  sphere: Sphere,
  actor: string,
) {
  const res = await tx.execute(
    sql`select 1 from company_profiles where tenant_id = ${tenantId()} and charitable limit 1`,
  );
  if (!res.rows.length) throw charitableRequired();
  await writeSphere(tx, bookingId, sphere, null, actor);
}
