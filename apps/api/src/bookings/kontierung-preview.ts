import { BadRequestException, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import {
  normalizeTaxFields,
  taxCaseIssues,
  type TaxFields,
} from '../common/tax-cases';
import { taxFromNet, toEur, toMinor } from '../money';

/**
 * Schreibfreie Prüfung eines noch nicht gespeicherten Kontierungsentwurfs.
 *
 * Es wird nichts angelegt: weder ein temporärer Buchungssatz noch eine
 * Vorschau über produktive Entwürfe. Bewertet wird mit denselben vorhandenen
 * Fachfunktionen (`normalizeTaxFields`, `taxCaseIssues`) und derselben
 * Geldberechnung wie der spätere Writer.
 *
 * Für bereits gespeicherte Journal-IDs bleibt `POST /v1/bookings/posting-preview`
 * der zuständige Vertrag; diese Prüfung ist ausdrücklich keine Festschreibung.
 */

export interface KontierungAccount {
  id: string;
  number: string;
  name: string;
  framework: string;
}

export interface KontierungIssue {
  code: string;
  message: string;
}

export interface KontierungAccountPair {
  coa_id: string;
  counter_coa_id: string;
  amount: number;
  amount_eur: string;
}

export interface KontierungPreview {
  bank_id: string;
  /** Erwartete Journalwirkung des Entwurfs, keine gespeicherten Werte. */
  effect: {
    amount: number;
    amount_eur: string;
    tax_amount: number;
    tax_amount_eur: string;
    currency: string;
    /** Vorzeichen der Bankseite aus Sicht der Bankquelle. */
    bank_effect: number;
    /** Steuerkomponenten erzeugt der Server erst beim Festschreiben. */
    tax_components_expected: boolean;
  };
  accounts: {
    debit: KontierungAccount | null;
    credit: KontierungAccount | null;
    bank: KontierungAccount | null;
  };
  positions: KontierungAccountPair[];
  can_save: boolean;
  blocking_issues: KontierungIssue[];
  warning_issues: KontierungIssue[];
  tax: TaxFields;
}

export interface KontierungPositionInput {
  coa_id: string;
  counter_coa_id: string;
  amount_eur?: string | number;
  amount?: number;
  tax_category?: string | null;
  tax_subcase?: string | null;
  tax_rate_status?: TaxFields['tax_rate_status'];
  tax_rate?: string | number | null;
  input_tax_deduction?: TaxFields['input_tax_deduction'];
  input_tax_deduction_percent?: number | null;
  input_tax_deduction_basis?: string | null;
  input_tax_deduction_reason?: string | null;
  tax_context?: Record<string, unknown>;
  notes?: string;
}

export interface KontierungPreviewInput {
  bank_id: string;
  coa_id?: string | null;
  counter_coa_id?: string | null;
  amount_eur?: string | number;
  amount?: number;
  booking_date?: string;
  tax_date?: string | null;
  tax_category?: string | null;
  tax_subcase?: string | null;
  tax_rate_status?: TaxFields['tax_rate_status'];
  tax_rate?: string | number | null;
  input_tax_deduction?: TaxFields['input_tax_deduction'];
  input_tax_deduction_percent?: number | null;
  input_tax_deduction_basis?: string | null;
  input_tax_deduction_reason?: string | null;
  tax_context?: Record<string, unknown>;
  /** Buchungsart des späteren Satzes; Default ist der manuelle Vorgang. */
  posting_kind?: 'manual' | 'payment';
  positions?: KontierungPositionInput[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Dieselbe Steuerbetragsberechnung wie `BookingsService.create`. */
function calculatedTax(fields: TaxFields, amount: number): number {
  return fields.tax_rate_status === 'known' &&
    fields.tax_rate !== null &&
    [
      'domestic-sale',
      'domestic-purchase',
      'rc-incoming-eu-service',
      'rc-incoming-foreign-service',
    ].includes(fields.tax_category ?? '')
    ? taxFromNet(amount, fields.tax_rate)
    : 0;
}

function parseAmount(input: {
  amount_eur?: string | number;
  amount?: number;
}): number {
  if (input.amount_eur !== undefined) {
    try {
      return toMinor(input.amount_eur);
    } catch {
      throw new BadRequestException({
        error: 'bad_request',
        field: 'amount_eur',
      });
    }
  }
  if (input.amount !== undefined) {
    const value = Math.trunc(Number(input.amount));
    if (!Number.isSafeInteger(value))
      throw new BadRequestException({ error: 'bad_request', field: 'amount' });
    return value;
  }
  throw new BadRequestException({ error: 'bad_request', field: 'amount_eur' });
}

async function loadAccounts(
  tx: DbExecutor,
  tenant: string,
  ids: string[],
): Promise<Map<string, KontierungAccount>> {
  const unique = [...new Set(ids.filter((id) => UUID.test(id)))];
  if (!unique.length) return new Map();
  const result = await tx.execute(
    sql`select id,number,name,framework from chart_of_accounts where tenant_id=${tenant}
    and id in (${sql.join(
      unique.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) order by id`,
  );
  return new Map(
    (result.rows as KontierungAccount[]).map((row) => [
      String(row.id),
      {
        id: String(row.id),
        number: String(row.number),
        name: String(row.name),
        framework: String(row.framework),
      },
    ]),
  );
}

interface BankHeader {
  id: string;
  booking_date: Date | string;
  amount: number | string;
  currency: string;
  bank_account_id: string | null;
  coa_id: string | null;
  status: string;
}

/**
 * Prüft einen geplanten Kontierungsentwurf für eine Bankquelle. Der
 * Bankkopf liefert Datum, Währung und die erwartete Bankseite; die fachliche
 * Bewertung entspricht dem späteren Festschreibungspfad.
 */
export async function kontierungPreview(
  tx: DbExecutor,
  tenant: string,
  input: KontierungPreviewInput,
): Promise<KontierungPreview> {
  if (!input || typeof input !== 'object')
    throw new BadRequestException({ error: 'bad_request' });
  if (typeof input.bank_id !== 'string' || !UUID.test(input.bank_id))
    throw new BadRequestException({ error: 'bad_request', field: 'bank_id' });

  const headerResult = await tx.execute(
    sql`select id,booking_date,amount,currency,bank_account_id,coa_id,status from bookings
    where tenant_id=${tenant} and type='bank' and id=${input.bank_id}::uuid`,
  );
  const header = headerResult.rows[0] as BankHeader | undefined;
  if (!header) throw new NotFoundException({ error: 'not_found' });
  if (String(header.status) !== 'draft')
    throw new BadRequestException({ error: 'source_not_draft' });

  const bankAmount = Math.trunc(Number(header.amount));
  const bookingDate =
    header.booking_date instanceof Date
      ? header.booking_date.toISOString().slice(0, 10)
      : String(header.booking_date).slice(0, 10);

  const positions = input.positions ?? [];
  if (positions.length && (input.coa_id || input.counter_coa_id))
    throw new BadRequestException({ error: 'positions_conflict' });

  const requestedAccounts: string[] = [];
  if (input.coa_id) requestedAccounts.push(input.coa_id);
  if (input.counter_coa_id) requestedAccounts.push(input.counter_coa_id);
  for (const position of positions) {
    if (position.coa_id) requestedAccounts.push(position.coa_id);
    if (position.counter_coa_id)
      requestedAccounts.push(position.counter_coa_id);
  }
  const accounts = await loadAccounts(tx, tenant, requestedAccounts);

  const blocking_issues: KontierungIssue[] = [];
  const warning_issues: KontierungIssue[] = [];

  // Die erwartete Bankseite kommt aus derselben Auflösung wie das Lesemodell.
  const bankCoaResult =
    await tx.execute(sql`select bank_coa.coa_id as coa_id from bookings b
    left join lateral (
      select c.id as coa_id from chart_of_accounts c
      where c.tenant_id=b.tenant_id and (
        c.id=b.coa_id
        or (b.coa_id is null and b.bank_account_id is not null and exists(
          select 1 from bank_accounts ba2 where ba2.tenant_id=b.tenant_id
            and ba2.id=b.bank_account_id and ba2.skr_account=c.number)))
      order by c.id limit 1
    ) bank_coa on true
    where b.tenant_id=${tenant} and b.type='bank' and b.id=${input.bank_id}::uuid`);
  const bankCoaId =
    (bankCoaResult.rows[0] as { coa_id: string | null } | undefined)?.coa_id ??
    null;
  const bankAccount = bankCoaId ? (accounts.get(bankCoaId) ?? null) : null;

  const resolvedPositions: KontierungAccountPair[] = [];
  const check = (
    coaId: string | null | undefined,
    counterCoaId: string | null | undefined,
    amount: number,
    label: string,
  ) => {
    if (!coaId || !counterCoaId) {
      blocking_issues.push({
        code: 'accounts_required',
        message: `${label}: Soll- und Habenkonto müssen angegeben sein.`,
      });
      return;
    }
    const debit = accounts.get(coaId);
    const credit = accounts.get(counterCoaId);
    if (!debit || !credit) {
      blocking_issues.push({
        code: 'accounts_required',
        message: `${label}: Beide Konten müssen im eigenen Mandanten vorhanden sein.`,
      });
      return;
    }
    if (coaId === counterCoaId) {
      blocking_issues.push({
        code: 'same_account',
        message: `${label}: Soll- und Habenkonto müssen verschieden sein.`,
      });
      return;
    }
    if (amount === 0) {
      blocking_issues.push({
        code: 'zero_amount',
        message: `${label}: Der Betrag darf nicht null sein.`,
      });
      return;
    }
    resolvedPositions.push({
      coa_id: coaId,
      counter_coa_id: counterCoaId,
      amount,
      amount_eur: toEur(amount),
    });
  };

  const taxInputRecord: Record<string, unknown> = {
    tax_category: input.tax_category,
    tax_subcase: input.tax_subcase,
    tax_rate_status: input.tax_rate_status,
    tax_rate: input.tax_rate,
    input_tax_deduction: input.input_tax_deduction,
    input_tax_deduction_percent: input.input_tax_deduction_percent,
    input_tax_deduction_basis: input.input_tax_deduction_basis,
    input_tax_deduction_reason: input.input_tax_deduction_reason,
    tax_context: input.tax_context,
  };
  for (const key of Object.keys(taxInputRecord))
    if (taxInputRecord[key] === undefined) delete taxInputRecord[key];

  let fields: TaxFields;
  if (positions.length) {
    for (const position of positions) {
      const amount = parseAmount({
        amount_eur: position.amount_eur,
        amount: position.amount,
      });
      check(position.coa_id, position.counter_coa_id, amount, 'Position');
    }
    const total = resolvedPositions.reduce((sum, p) => sum + p.amount, 0);
    if (positions.length && total !== bankAmount)
      blocking_issues.push({
        code: 'allocation_total_mismatch',
        message: `Die Positionen ergeben ${toEur(total)} EUR, die Bankquelle jedoch ${toEur(bankAmount)} EUR.`,
      });
    try {
      fields = normalizeTaxFields({});
    } catch {
      fields = normalizeTaxFields({});
    }
    warning_issues.push({
      code: 'positions_tax_review_required',
      message:
        'Mehrpositionskontierung: Steuerangaben je Position müssen bestätigt sein; die automatischen Steuerkomponenten entstehen beim Festschreiben.',
    });
  } else {
    const amount = parseAmount({
      amount_eur: input.amount_eur ?? header.amount,
      amount: input.amount,
    });
    check(input.coa_id, input.counter_coa_id, amount, 'Kontierung');
    try {
      fields = normalizeTaxFields(taxInputRecord);
    } catch (error) {
      fields = normalizeTaxFields({});
      const response =
        error instanceof BadRequestException &&
        typeof error.getResponse() === 'object'
          ? (error.getResponse() as Record<string, unknown>)
          : {};
      blocking_issues.push({
        code:
          typeof response.code === 'string'
            ? response.code
            : 'invalid_tax_fields',
        message:
          typeof response.message === 'string'
            ? response.message
            : 'Die Steuerangaben sind ungültig.',
      });
    }
  }

  const amount = positions.length
    ? bankAmount
    : parseAmount({
        amount_eur: input.amount_eur ?? header.amount,
        amount: input.amount,
      });

  if (
    !blocking_issues.some(
      (issue) =>
        issue.code.startsWith('invalid_tax') || issue.code.startsWith('tax_'),
    )
  ) {
    const debit = input.coa_id ? accounts.get(input.coa_id) : undefined;
    const credit = input.counter_coa_id
      ? accounts.get(input.counter_coa_id)
      : undefined;
    if (resolvedPositions.length === 1 && debit && credit) {
      for (const issue of taxCaseIssues(
        {
          ...fields,
          type: 'entry',
          currency: 'EUR',
          posting_kind: input.posting_kind ?? 'manual',
          booking_date: input.booking_date ?? bookingDate,
          tax_date: input.tax_date ?? null,
          amount,
          tax_amount: calculatedTax(fields, amount),
          parent_booking_id: input.bank_id,
          coa_number: debit.number,
          coa_framework: debit.framework,
          counter_coa_number: credit.number,
          counter_coa_framework: credit.framework,
        },
        'posting',
      )) {
        blocking_issues.push(issue);
      }
      if (
        [
          'domestic-sale',
          'domestic-purchase',
          'rc-incoming-eu-service',
          'rc-incoming-foreign-service',
        ].includes(fields.tax_category ?? '') &&
        fields.tax_rate_status === 'known' &&
        fields.tax_rate !== null
      ) {
        const expectedTax = calculatedTax(fields, amount);
        if (expectedTax === 0 && amount !== 0)
          warning_issues.push({
            code: 'tax_amount_zero',
            message:
              'Der Steuersatz ist bekannt, aber der erwartete Steuerbetrag ist null. Vor dem Speichern prüfen.',
          });
      }
    }
  }

  const taxComponentsExpected =
    resolvedPositions.length === 1 &&
    [
      'domestic-sale',
      'domestic-purchase',
      'rc-incoming-eu-service',
      'rc-incoming-foreign-service',
    ].includes(fields.tax_category ?? '') &&
    fields.tax_rate_status === 'known' &&
    fields.tax_rate !== null;
  const taxAmount = taxComponentsExpected ? calculatedTax(fields, amount) : 0;
  if (taxComponentsExpected)
    warning_issues.push({
      code: 'tax_components_expected',
      message:
        'Die Steuerkomponenten werden beim Festschreiben serverseitig erzeugt und steuern die UStVA-Zuordnung.',
    });

  // Vorzeichenregel aus `booking_bank_lifecycle`: die Bankseite muss zur
  // Richtung der Kontobewegung passen. Ein Zufluss gehört ins Soll, ein
  // Abfluss ins Haben; sonst kann keine vollständige Zuordnung entstehen.
  const bankEffect =
    resolvedPositions.length === 1 && bankCoaId
      ? resolvedPositions[0].coa_id === bankCoaId
        ? Math.abs(amount)
        : resolvedPositions[0].counter_coa_id === bankCoaId
          ? -Math.abs(amount)
          : 0
      : 0;
  if (resolvedPositions.length === 1 && bankCoaId && bankAmount !== 0) {
    const directionMatches =
      bankAmount > 0
        ? bankEffect === Math.abs(amount)
        : bankEffect === -Math.abs(amount);
    if (!directionMatches)
      blocking_issues.push({
        code: 'bank_direction_mismatch',
        message: `Die Bankseite steht auf der falschen Seite: ${bankAmount > 0 ? 'ein Zufluss' : 'ein Abfluss'} von ${toEur(bankAmount)} EUR gehört ${bankAmount > 0 ? 'ins Soll' : 'ins Haben'} des Bankkontos. Ohne passende Richtung entsteht keine vollständige Zuordnung.`,
      });
  }

  return {
    bank_id: input.bank_id,
    effect: {
      amount,
      amount_eur: toEur(amount),
      tax_amount: taxAmount,
      tax_amount_eur: toEur(taxAmount),
      currency: String(header.currency ?? 'EUR'),
      bank_effect: bankEffect,
      tax_components_expected: taxComponentsExpected,
    },
    accounts: {
      debit:
        resolvedPositions.length === 1
          ? (accounts.get(resolvedPositions[0].coa_id) ?? null)
          : null,
      credit:
        resolvedPositions.length === 1
          ? (accounts.get(resolvedPositions[0].counter_coa_id) ?? null)
          : null,
      bank: bankAccount,
    },
    positions: resolvedPositions,
    can_save: blocking_issues.length === 0,
    blocking_issues,
    warning_issues,
    tax: fields,
  };
}
