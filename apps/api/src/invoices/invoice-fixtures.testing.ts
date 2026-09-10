import { randomUUID } from 'node:crypto';
import type { DatabaseService } from '../database/database.service';

/** Real tenant-bound master data for invoice tests, not a supplied snapshot bypass. */
export async function seedInvoiceParty(
  database: DatabaseService,
  tenant: string,
  kind: 'own' | 'customer',
  snapshot: Record<string, unknown>,
): Promise<string> {
  const id = randomUUID();
  await database.pool.query(
    "insert into contacts(id,tenant_id,entity_type,display_name,email,phone,website) values($1,$2,'company',$3,$4,$5,$6)",
    [
      id,
      tenant,
      snapshot.name,
      snapshot.email ?? '',
      snapshot.phone ?? '',
      snapshot.website ?? '',
    ],
  );
  await database.pool.query(
    'insert into contact_type_links(tenant_id,contact_id,type) values($1,$2,$3)',
    [tenant, id, kind],
  );
  await database.pool.query(
    "insert into contact_addresses(id,tenant_id,contact_id,kind,street,zip,city,country) values($1,$2,$3,'billing',$4,$5,$6,$7)",
    [
      randomUUID(),
      tenant,
      id,
      snapshot.street ?? '',
      snapshot.zip ?? '',
      snapshot.city ?? '',
      snapshot.country ?? 'DE',
    ],
  );
  await database.pool.query(
    'insert into company_details(tenant_id,contact_id,legal_name,tax_number,tax_id,iban,bic) values($1,$2,$3,$4,$5,$6,$7)',
    [
      tenant,
      id,
      snapshot.name,
      snapshot.tax_number ?? '',
      snapshot.tax_id ?? '',
      snapshot.iban ?? '',
      snapshot.bic ?? '',
    ],
  );
  return id;
}
