import { sql } from 'drizzle-orm';

// Correlated to invoice alias i. Both archived PDFs must have been accepted;
// provider acceptance is not proof of receipt. Shared by list and write gates.
export const supplementAccepted = sql`exists (
  select 1 from invoice_tax_supplements s
  join invoice_tax_supplement_attempts a on a.tenant_id=s.tenant_id and a.supplement_id=s.id and a.invoice_id=s.invoice_id
  join invoice_tax_supplement_outcomes o on o.tenant_id=a.tenant_id and o.attempt_id=a.id
  where s.tenant_id=i.tenant_id and s.invoice_id=i.id and o.status='smtp_accepted'
)`;
