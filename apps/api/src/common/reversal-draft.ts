import { sql, type SQL } from 'drizzle-orm';

/** `x` belongs to a reversal that is still a draft and that nothing else keeps
 * track of. All rows of its group go together; the original was never changed.
 * Fee runs and appropriations take their own reversals back. */
export const removableReversalSql = (tenant: SQL, x: SQL): SQL =>
  sql`(${x}.reversal_of is not null and ${x}.status='draft'
    and ${x}.journal_draft_version='period-lock-v1' and ${x}.journal_group_id is not null
    and not exists(select 1 from bookings g
      where g.tenant_id=${tenant} and g.journal_group_id=${x}.journal_group_id
        and (g.status<>'draft' or g.posted_at is not null or g.reversal_of is null
          or g.posting_kind not in ('manual','manual-tax','payment','import')
          or g.invoice_id is not null or g.invoice_payment_id is not null
          or g.invoice_correction_id is not null or g.invoice_refund_id is not null
          or g.monthly_service_event_id is not null
          or exists(select 1 from profit_appropriation_bookings p
            where p.tenant_id=${tenant} and p.booking_id=g.id)
          or exists(select 1 from fee_run_items f where f.tenant_id=${tenant}
            and (f.booking_id=g.reversal_of or f.payment_booking_id=g.reversal_of
              or g.document_number='BL-'||upper(left(f.run_id::text,8))||'-'
                ||upper(left(replace(f.id::text,'-',''),12)))))))`;
