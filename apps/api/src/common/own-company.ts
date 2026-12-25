import { sql } from 'drizzle-orm';
import type { DbExecutor } from './audit';
import { tenantId } from './tenant';
import { workflowRecordFilter } from './workflow-removal';

export interface OwnCompany {
  name: string;
  street: string;
  zip: string;
  city: string;
  tax_number: string;
}

/** Name, address and tax number of the own company (contact type `own`). */
export async function readOwnCompany(exec: DbExecutor): Promise<OwnCompany> {
  const res = await exec.execute(sql`
    select coalesce(nullif(d.legal_name, ''), c.display_name, t.name) as name,
      coalesce(a.street, '') as street, coalesce(a.zip, '') as zip,
      coalesce(a.city, '') as city, coalesce(d.tax_number, '') as tax_number
    from tenants t
    left join lateral (select c.* from contacts c
      join contact_type_links l on l.tenant_id = c.tenant_id
        and l.contact_id = c.id and l.type = 'own'
      where c.tenant_id = t.id
        and ${workflowRecordFilter('contact', sql`c.id`)}
      order by c.created_at asc, c.id limit 1) c on true
    left join company_details d on d.tenant_id = t.id and d.contact_id = c.id
    left join lateral (select a.* from contact_addresses a
      where a.tenant_id = t.id and a.contact_id = c.id
      order by (a.street <> '') desc, a.id limit 1) a on true
    where t.id = ${tenantId()}`);
  return res.rows[0] as OwnCompany;
}
