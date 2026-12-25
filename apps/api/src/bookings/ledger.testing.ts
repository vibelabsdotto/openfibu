import { randomUUID } from 'node:crypto';
import { runWithTenant, type TenantContext } from '../common/tenant';
import { openTestSchema } from '../database/pg-schema.testing';
import { BilanzService } from '../bilanz/bilanz.service';
import { DocumentsService } from '../documents/documents.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { commitPeriodLock, inspectPeriodLock } from '../periods/period-lock';
import { BookingsService } from './bookings.service';
import { CentsService } from './cents.service';
import type { CreateBookingDto } from './dto';

const PDF =
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';

/** One synthetic company with the real booking services in an own schema. */
export async function openTestLedger(prefix: string, accounts: string[]) {
  const { db, close } = await openTestSchema(prefix);
  const tenant = randomUUID();
  const context: TenantContext = {
    tenantId: tenant,
    email: 'owner@synthetic.invalid',
    role: 'owner',
  };
  const as = <T>(fn: () => Promise<T>) => runWithTenant(context, fn);
  await db.pool.query(
    'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
    [tenant],
  );
  const ids: Record<string, string> = {};
  for (const number of accounts) {
    ids[number] = randomUUID();
    await db.pool.query(
      `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$3)`,
      [ids[number], tenant, number],
    );
  }
  const bankAccount = randomUUID();
  await db.pool.query(
    `INSERT INTO bank_accounts(id,tenant_id,name,skr_account) VALUES($1,$2,'Testbank','1800')`,
    [bankAccount, tenant],
  );
  const documents = new DocumentsService(db);
  const bookings = new BookingsService(db, new LegalFormsService(db));
  const bilanz = new BilanzService(db);
  const cents = new CentsService(db, documents, bookings);
  const document = (number = randomUUID().slice(0, 8), date = '2026-10-05') =>
    as(async () => {
      const { id } = await documents.create(
        { date, number, info: 'Testbeleg' },
        {
          filename: `${randomUUID()}.pdf`,
          buffer: Buffer.from(`${PDF}%${randomUUID()}\n`),
        },
      );
      return id;
    });
  const add = async (
    debit: string,
    credit: string,
    amount_eur: string | number,
    over: Partial<CreateBookingDto> = {},
  ) =>
    as(async () =>
      bookings.create(
        {
          type: 'entry',
          booking_date: '2026-10-05',
          coa_id: ids[debit],
          counter_coa_id: ids[credit],
          amount_eur,
          currency: 'EUR',
          posting_kind: 'manual',
          tax_rate_status: 'not-applicable',
          tax_rate: null,
          input_tax_deduction: 'not-applicable',
          document_id: over.document_id ?? (await document()),
          ...over,
        },
        context.email,
      ),
    );
  /** A bank transaction on 1800 with its original. */
  const bank = async (
    amount_eur: string | number,
    booking_date = '2026-10-05',
  ) =>
    as(async () => {
      const row = await bookings.create(
        {
          type: 'bank',
          booking_date,
          coa_id: ids['1800'],
          amount_eur,
          currency: 'EUR',
          document_id: await document(undefined, booking_date),
        },
        context.email,
      );
      return row.id;
    });
  const preview = (period: string) =>
    as(() =>
      db.transaction(
        async (tx) => (await inspectPeriodLock(tx, tenant, period)).preview,
      ),
    );
  const lock = (period: string) =>
    as(() =>
      db.transaction(async (tx) => {
        const found = (await inspectPeriodLock(tx, tenant, period)).preview;
        if (found.blocking_issues.length)
          throw new Error(JSON.stringify(found.blocking_issues));
        return commitPeriodLock(
          tx,
          tenant,
          period,
          {
            version: 'period-lock-v1',
            expected_fingerprint: found.fingerprint,
            idempotency_key: randomUUID(),
          },
          context.email,
        );
      }),
    );
  /** Error code of a refused call, or `ok`. */
  const code = (fn: () => Promise<unknown>) =>
    as(fn).then(
      () => 'ok',
      (e: Error & { getResponse?: () => { error?: string } }) =>
        e.getResponse?.().error ?? e.message,
    );
  return {
    db,
    close,
    tenant,
    ids,
    as,
    actor: context.email,
    bookings,
    bilanz,
    cents,
    document,
    add,
    bank,
    preview,
    lock,
    code,
  };
}
export type TestLedger = Awaited<ReturnType<typeof openTestLedger>>;

export const NO_VAT = {
  tax_category: 'domestic-purchase',
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  input_tax_deduction: 'not-deductible',
} as const;
export const VAT_19 = {
  tax_category: 'domestic-purchase',
  tax_rate_status: 'known',
  tax_rate: 19,
  input_tax_deduction: 'deductible',
} as const;
export const PAYMENT = { posting_kind: 'payment' } as const;
