import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { type DbExecutor, writeAudit } from '../common/audit';
import { tenantId } from '../common/tenant';
import { profileForm } from '../legal-forms/catalogue';
import { sphereScheme } from '../legal-forms/profile';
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

type SchemeFacts = Parameters<typeof sphereScheme>[0];

/** 409 unless one of the states has spheres; only a charitable body has a
 * Zweckbetrieb. */
export function assertSpheres(
  profiles: readonly SchemeFacts[],
  spheres: readonly (Sphere | null)[] = [],
) {
  const schemes = profiles.map(sphereScheme);
  if (schemes.includes('charitable')) return;
  if (!schemes.includes('separate_income')) throw charitableRequired();
  if (spheres.includes('purpose'))
    throw new ConflictException({
      error: 'sphere_unavailable',
      message:
        'Einen Zweckbetrieb gibt es nur, wenn ihr gemeinnützig seid. Wähle „Wirtschaftlicher Betrieb“.',
    });
}
/** Members decide what the sphere of the purpose is called. */
export const hasMembers = (profile: { legal_form: string }): boolean =>
  profileForm(profile)?.separate_income?.members ?? true;

/** Sphere of a new booking, in the transaction that creates it. */
export async function writeInitialSphere(
  tx: DbExecutor,
  bookingId: string,
  sphere: Sphere,
  actor: string,
) {
  const res = await tx.execute(
    sql`select legal_form, charitable, profit_method from company_profiles
      where tenant_id = ${tenantId()}`,
  );
  assertSpheres(res.rows as unknown as SchemeFacts[], [sphere]);
  await writeSphere(tx, bookingId, sphere, null, actor);
}
