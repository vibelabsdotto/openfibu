import { BadRequestException, Injectable } from '@nestjs/common';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { explainingProfile } from '../legal-forms/profile';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { resolveNoVatComponentValidity } from '../bookings/no-vat-purchase';
import { resolveDraftComponentValidity } from '../bookings/tax-components';
import { DatabaseService } from '../database/database.service';
import { aggregateUstva, type UstvaInput, type UstvaSums } from '../common/tax';
import { currentTenant, tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import {
  assetSourceColumns,
  databaseText,
  readTaxSource,
  taxSourceColumns,
} from './tax-source';
import {
  readMonthlyTaxReport,
  monthlyMoneySum,
  monthlyReportHash,
} from '../invoices/monthly-services/reporting';
import {
  capitalOriginalValid,
  type CapitalClassification,
} from '../bookings/capital-classification';
import {
  attachInvoiceAdjustmentSources,
  attachTaxCaseEvidence,
} from './invoice-adjustment-source';
import { assertUstvaFormYear } from './form-years';
import { rowJson } from './row-shape';

/** Read-only 2026 calculation. A fingerprint is not an archived submission. */
@Injectable()
export class UstvaService {
  constructor(private readonly databaseService: DatabaseService) {}

  /**
   * Anzeigeangaben zu Quellbuchungen (Belegnummer, Buchungstext, Konten).
   * Reine Lesesicht neben dem Snapshot, nie Teil des Fingerprints.
   */
  async sourceLabels(ids: string[]): Promise<
    Record<
      string,
      {
        document_number: string | null;
        notes: string | null;
        account: string | null;
        counter_account: string | null;
      }
    >
  > {
    const unique = [...new Set(ids)].filter((id) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      ),
    );
    if (!unique.length) return {};
    const res = await this.databaseService.db.execute(sql`
      select b.id, b.document_number, b.notes,
        nullif(concat_ws(' ', debit.number, debit.name), '') as account,
        nullif(concat_ws(' ', credit.number, credit.name), '') as counter_account
      from bookings b
      left join chart_of_accounts debit on debit.tenant_id=b.tenant_id and debit.id=b.coa_id
      left join chart_of_accounts credit on credit.tenant_id=b.tenant_id and credit.id=b.counter_coa_id
      where b.tenant_id=${tenantId()} and b.id in (${sql.join(
        unique.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
    const text = (value: unknown) =>
      typeof value === 'string' && value.trim() ? value : null;
    return Object.fromEntries(
      res.rows.map((row) => [
        String(row.id),
        {
          document_number: text(row.document_number),
          notes: text(row.notes),
          account: text(row.account),
          counter_account: text(row.counter_account),
        },
      ]),
    );
  }

  /**
   * Eigene Firma für den ELSTER-Export: genau ein aktiver Kontakt vom Typ
   * `own` mit Firmendaten. Mehrdeutig oder fehlend wird abgelehnt.
   */
  async ownCompany(contactId?: string): Promise<{
    name: string;
    street: string;
    zip: string;
    city: string;
    phone: string;
    email: string;
    tax_number: string;
  }> {
    const res = await this.databaseService.db.execute(sql`
      select c.id, c.display_name, c.email, c.phone, co.legal_name, co.tax_number,
        a.street, a.zip, a.city
      from contacts c
      join contact_type_links l on l.tenant_id=c.tenant_id and l.contact_id=c.id and l.type='own'
      left join lateral (select * from contact_addresses a where a.tenant_id=c.tenant_id and a.contact_id=c.id
        order by case when a.kind='billing' then 0 else 1 end, a.id limit 1) a on true
      left join company_details co on co.tenant_id=c.tenant_id and co.contact_id=c.id
      where c.tenant_id=${tenantId()} and c.entity_type='company'
        and ${contactId ? sql`c.id=${contactId}` : sql`true`}
        and ${workflowRecordFilter('contact', sql`c.id`)}
      order by c.display_name`);
    const rows = res.rows;
    if (rows.length !== 1)
      throw new BadRequestException({
        error: rows.length ? 'own_company_ambiguous' : 'own_company_missing',
        // Bei mehreren eigenen Firmen wählt der Aufrufer ausdrücklich, nie der Server.
        candidates: rows.map((r) => ({
          id: r.id,
          name: r.legal_name ?? r.display_name,
        })),
      });
    const r = rows[0] ?? {};
    const text = (v: unknown) => (typeof v === 'string' ? v : '');
    return {
      name: text(r.legal_name) || text(r.display_name),
      street: text(r.street),
      zip: text(r.zip),
      city: text(r.city),
      phone: text(r.phone),
      email: text(r.email),
      tax_number: text(r.tax_number),
    };
  }

  /** Soll oder Ist laut Unternehmensprofil am Ende des Zeitraums; ohne Profil
   * weiterhin `soll`. */
  async defaultMethod(period: string): Promise<'soll' | 'ist'> {
    const profiles = await new LegalFormsService(
      this.databaseService,
    ).profiles();
    const quarter = /-Q([1-4])$/.exec(period ?? '')?.[1];
    const end = quarter
      ? `${period.slice(0, 5)}${String(Number(quarter) * 3).padStart(2, '0')}-31`
      : `${period}-31`;
    return explainingProfile(profiles, end)?.vat_method ?? 'soll';
  }

  /**
   * Rechenvorschau über das Journal. Mit `includeDrafts` fließen aktive
   * Entwürfe ein und werden getrennt als Entwurfs-Anteil ausgewiesen;
   * ohne die Option rechnet nur der festgeschriebene Stand (`posted`,
   * `reversed`). Filing-Snapshots nutzen bewusst die zweite Variante.
   */
  async preview(
    period: string,
    method: string,
    includeDrafts = false,
  ): Promise<UstvaSums> {
    const [sums] = await this.previews([period], method, includeDrafts);
    return sums;
  }

  /** `preview` für mehrere Zeiträume aus einem Lesen des Journals. */
  async previews(
    periods: readonly string[],
    method: string,
    includeDrafts = false,
  ): Promise<UstvaSums[]> {
    const ranges = periods.map((period) => {
      // Späteres Jahr ohne amtliches Muster: ausdrücklich gesperrt (409), keine Werte.
      assertUstvaFormYear(period);
      const match = /^2026-(?:(0[1-9]|1[0-2])|Q([1-4]))$/.exec(period);
      if (!match)
        throw new BadRequestException({
          error: 'bad_period',
          supported_schema: '2026',
        });
      const month = match[1]
        ? Number(match[1])
        : (Number(match[2]) - 1) * 3 + 1;
      const length = match[1] ? 1 : 3;
      return {
        period,
        from: `2026-${String(month).padStart(2, '0')}-01`,
        to: new Date(Date.UTC(2026, month - 1 + length, 0))
          .toISOString()
          .slice(0, 10),
      };
    });
    if (method !== 'soll' && method !== 'ist')
      throw new BadRequestException({ error: 'bad_tax_method' });
    const first = ranges.map((r) => r.from).sort()[0];
    const last = ranges
      .map((r) => r.to)
      .sort()
      .at(-1)!;
    const tid = tenantId();
    const journalStatuses = includeDrafts
      ? sql`('posted','reversed','draft')`
      : sql`('posted','reversed')`;
    // Entfernte (archivierte) Entwürfe sind keine Journal-Kandidaten und
    // würden nie per Lock festgeschrieben. Der festgeschriebene Pfad bleibt
    // ohne die Option Byte-identisch zum bisherigen Verhalten.
    const draftGuard = (status: SQLWrapper, id: SQLWrapper) =>
      includeDrafts
        ? sql`and (${status} in ('posted','reversed') or ${workflowRecordFilter('booking', id)})`
        : sql``;
    const result = await this.databaseService.db.execute<
      Record<string, unknown>
    >(
      sql`with recursive import_directions as (
          select id, case when amount < 0 then -1 else 1 end as direction
          from bookings where tenant_id = ${tid} and posting_kind = 'import' and reversal_of is null
          union all
          select b.id, d.direction from bookings b join import_directions d on b.reversal_of = d.id
          where b.tenant_id = ${tid} and b.posting_kind = 'import'
        )
        select b.id, b.type, b.coa_id, b.counter_coa_id,
          debit.framework as coa_framework, debit.number as coa_number,
          credit.framework as counter_coa_framework, credit.number as counter_coa_number,
          b.posting_kind, ${taxSourceColumns}, ${assetSourceColumns}, b.amount, b.tax_amount,
          b.parent_booking_id, b.currency, b.reversal_of, b.booking_date, b.tax_date, b.status,
          b.invoice_id, b.invoice_payment_id, b.invoice_correction_id, b.invoice_refund_id, b.monthly_service_event_id,
          to_jsonb(cc)::text as classification_json, capital_classification_valid(cc)::text as classification_valid, cd.path as classification_path, ce.document_sha256 as classification_sha256, ce.document_bytes as classification_bytes,
          case when b.posting_kind='invoice-revenue'
            and b.tax_context->'invoice_service'->>'version'='ordinary-service-v1'
          then coalesce((select jsonb_agg(${rowJson('bookings', 'p')} order by p.id) from bookings p
            where p.tenant_id=b.tenant_id and p.invoice_id=b.invoice_id
              and p.posting_kind='invoice-payment' and p.status in ${journalStatuses} ${draftGuard(sql`p.status`, sql`p.id`)}
              and p.tax_context->'invoice_service'->>'version'='ordinary-service-v1'
              and p.tax_context->'invoice_service'->>'item_id'=b.tax_context->'invoice_service'->>'item_id'
              and p.booking_date::text < p.tax_context->'invoice_service'->>'service_date'), '[]'::jsonb)
          else null end as invoice_service_payments,
          d.direction as import_direction, i.seller_snapshot->>'tax_method' as invoice_tax_method
        from bookings b left join import_directions d on d.id = b.id
        left join booking_capital_classifications cc on cc.tenant_id=b.tenant_id and cc.booking_id=b.id
        left join booking_evidence ce on ce.tenant_id=cc.tenant_id and ce.id=cc.evidence_id
        left join documents cd on cd.tenant_id=cc.tenant_id and cd.id=cc.document_id
        left join chart_of_accounts debit on debit.tenant_id=b.tenant_id and debit.id=b.coa_id
        left join chart_of_accounts credit on credit.tenant_id=b.tenant_id and credit.id=b.counter_coa_id
        left join invoices i on i.tenant_id = b.tenant_id and i.id = b.invoice_id
          and b.posting_kind like 'invoice-%'
        where b.tenant_id = ${tid} and b.type = 'entry' and b.status in ${journalStatuses} ${draftGuard(sql`b.status`, sql`b.id`)}
          and coalesce(b.tax_date, b.booking_date) between ${first}::date and ${last}::date
        order by b.id`,
    );
    await resolveNoVatComponentValidity(
      this.databaseService.db,
      tid,
      result.rows,
    );
    // Entwurfs-Komponenten materialisieren sich erst beim Lock. Als gültig
    // gilt ein Entwurf, dessen Sperrzeit-Plan sauber ist — derselbe Planer,
    // der den Perioden-Lock prüft. Kaputte Entwürfe bleiben Blocker.
    if (includeDrafts)
      await resolveDraftComponentValidity(
        this.databaseService.db,
        tid,
        result.rows,
      );
    const rows: UstvaInput[] = result.rows.map((raw) => {
      const source = Object.fromEntries(
        Object.entries(raw).filter(
          ([key]) => !key.startsWith('classification_'),
        ),
      );
      return readTaxSource(source);
    });
    for (const [index, raw] of result.rows.entries()) {
      if (!raw.classification_json) continue;
      rows[index].capital_classification = {
        decision: JSON.parse(
          databaseText(raw.classification_json),
        ) as CapitalClassification,
        valid:
          raw.classification_valid === 'true' &&
          capitalOriginalValid({
            path: databaseText(raw.classification_path),
            document_sha256: databaseText(raw.classification_sha256),
            document_bytes: Number(raw.classification_bytes),
          }),
      };
    }
    const adjusted = await attachInvoiceAdjustmentSources(
      this.databaseService.db,
      rows,
      tid,
      includeDrafts,
    );
    const sources = await attachTaxCaseEvidence(
      this.databaseService.db,
      adjusted,
      tid,
      includeDrafts,
    );
    const sums: UstvaSums[] = [];
    for (const range of ranges)
      sums.push(
        await this.sums(
          sources.filter((row) => {
            const date = row.tax_date ?? row.booking_date ?? '';
            return date >= range.from && date <= range.to;
          }),
          range,
          method,
        ),
      );
    return sums;
  }

  private async sums(
    rows: UstvaInput[],
    { period, from, to }: { period: string; from: string; to: string },
    method: 'soll' | 'ist',
  ): Promise<UstvaSums> {
    const tid = tenantId();
    const resultTotals = aggregateUstva(rows, period, method, tid);
    for (const row of rows) {
      if (row.tax_components_valid === false)
        resultTotals.blocking_issues.push({
          id: row.id,
          reason: 'tax_component_provenance_invalid',
        });
    }
    if (rows.some((row) => row.tax_components_valid === false))
      resultTotals.warn.push('tax_component_provenance_invalid');
    const monthly = await readMonthlyTaxReport(
      this.databaseService.db,
      { tenant_id: tid, actor: currentTenant().email },
      from,
      to,
      method,
      { unsupportedAsBlocker: true },
    );
    // Preserve legacy fingerprints for tenants with no monthly contract.
    if (!monthly.sources.length) return resultTotals;
    resultTotals.kz81_basis_19 = monthlyMoneySum(
      resultTotals.kz81_basis_19,
      monthly.kz81_basis_19,
    );
    resultTotals.kz81_tax_19 = monthlyMoneySum(
      resultTotals.kz81_tax_19,
      monthly.kz81_tax_19,
    );
    resultTotals.kz83_balance = monthlyMoneySum(
      resultTotals.kz83_balance,
      monthly.kz81_tax_19,
    );
    // Monatsleistungen stammen ausschließlich aus nicht-entwurflichen
    // Journalgruppen und gehören daher zum festgeschriebenen Anteil.
    resultTotals.locked_totals.kz81_basis_19 = monthlyMoneySum(
      resultTotals.locked_totals.kz81_basis_19,
      monthly.kz81_basis_19,
    );
    resultTotals.locked_totals.kz81_tax_19 = monthlyMoneySum(
      resultTotals.locked_totals.kz81_tax_19,
      monthly.kz81_tax_19,
    );
    resultTotals.locked_totals.kz83_balance = monthlyMoneySum(
      resultTotals.locked_totals.kz83_balance,
      monthly.kz81_tax_19,
    );
    resultTotals.monthly_services = monthly;
    resultTotals.blocking_issues.push(
      ...monthly.blocking_issues.map((issue) => ({
        ...issue,
        id: issue.item_id ?? issue.invoice_id,
      })),
    );
    resultTotals.warn.push(
      ...new Set(monthly.blocking_issues.map((issue) => issue.reason)),
    );
    resultTotals.mapping_version += '+monthly-v2';
    resultTotals.snapshot_hash = monthlyReportHash({
      journal_snapshot_hash: resultTotals.snapshot_hash,
      monthly_services: monthly,
    });
    return resultTotals;
  }
}
