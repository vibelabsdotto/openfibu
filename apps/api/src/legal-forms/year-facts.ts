import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import type { YearFacts } from './profile';

/** What decides about the fiscal years of the company. */
export async function readYearFacts(exec: DbExecutor): Promise<YearFacts[]> {
  const result = await exec.execute(
    sql`select valid_from::text, founded_on::text, fiscal_year_start_month,
        legal_form, in_liquidation, extras
      from company_profiles where tenant_id = ${tenantId()} order by valid_from`,
  );
  return result.rows as unknown as YearFacts[];
}
