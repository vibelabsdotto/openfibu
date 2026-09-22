import { isEmail, isUUID } from 'class-validator';
import { HttpException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { toMinor } from '../../money';
import {
  computeTotals,
  invoiceLineNet,
  type InvoiceTotals,
} from '../invoice-math';
import {
  documentSettingsField,
  recipientField,
  discountField,
  optionalText,
  type DocumentSettings,
  type Recipient,
  type Discount,
} from '../document-settings';
import {
  TAX_NUMBER_RE,
  VAT_ID_RE,
  allowsMissingBuyer,
} from '../pdf-invoice-policy';
import {
  effectivePeriod,
  effectivePeriods,
  timingIssues,
} from '../service-period';
import {
  RequiredFieldsError,
  fail,
  isDate,
  issue,
  nonblank,
  record,
  type FieldIssue,
  type InvoiceStage,
} from './errors';
import {
  resolveMonthPeriod,
  resolvePaymentTerms,
  validateTemplatePeriod,
  type PaymentTerms,
  type TemplatePeriod,
} from './payment-terms';

export interface CurrentInvoiceContext {
  customer_id?: string;
  customer?: Record<string, unknown>;
  seller_id?: string;
  seller?: Record<string, unknown>;
}
export interface RequiredItem {
  name?: string | null;
  discount?: Discount | null;
  article_id: string | null;
  description: string;
  quantity: string;
  unit: string;
  net_price: number;
  tax_rate: string;
  tax_exemption_reason?: string;
  service_period?: TemplatePeriod;
  service_period_start?: string;
  service_period_end?: string;
}
export interface PreparedTemplate extends Record<string, unknown> {
  name: string;
  contact_id: string;
  buyer_snapshot: Record<string, unknown>;
  notes: string;
  payment_terms: PaymentTerms;
  items: RequiredItem[];
}
export type DraftItem = Omit<
  RequiredItem,
  'quantity' | 'net_price' | 'tax_rate' | 'unit'
> & {
  quantity: string | null;
  net_price: number | null;
  tax_rate: string | null;
  unit: string;
};
export type DraftPaymentTerms = Partial<PaymentTerms>;
export interface PreparedDraft extends Record<string, unknown> {
  net_total: number | null;
  tax_total: number | null;
  gross_total: number | null;
  document_settings: DocumentSettings | null;
  recipient: Recipient | null;
  contact_id: string | null;
  seller_contact_id: string | null;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  notes: string;
  issue_date: string | null;
  due_date: string | null;
  valid_until: string | null;
  delivery_date?: string;
  service_period_start?: string;
  service_period_end?: string;
  payment_terms: DraftPaymentTerms | null;
  items: DraftItem[];
}
export function hasAmounts<
  T extends { quantity: unknown; net_price: unknown; tax_rate: unknown },
>(
  item: T,
): item is T & {
  quantity: string | number;
  net_price: number;
  tax_rate: string | number;
} {
  return (
    item.quantity != null &&
    item.quantity !== '' &&
    item.net_price != null &&
    item.tax_rate != null &&
    item.tax_rate !== ''
  );
}
function draftPayment(input: Record<string, unknown>, issues: FieldIssue[]) {
  const raw = input.payment_terms;
  const terms = record(raw);
  const suppliedDue = isDate(input.due_date) ? input.due_date : null;
  if (raw == null) {
    issues.push(issue('payment_terms'));
    return { payment_terms: null, due_date: suppliedDue };
  }
  if (!terms) {
    issues.push(issue('payment_terms', 'invalid'));
    return { payment_terms: null, due_date: suppliedDue };
  }
  const kind = terms.kind;
  if (
    kind != null &&
    (typeof kind !== 'string' ||
      !['relative', 'fixed', 'custom'].includes(kind))
  )
    issues.push(issue('payment_terms.kind', 'invalid'));
  for (const key of Object.keys(terms)) {
    if (
      !(
        kind === 'relative'
          ? ['kind', 'anchor', 'days', 'text']
          : kind == null
            ? ['kind', 'anchor', 'days', 'due_date', 'text']
            : ['kind', 'due_date', 'text']
      ).includes(key)
    )
      issues.push(issue(`payment_terms.${key}`, 'forbidden'));
  }
  if (terms.anchor != null && terms.anchor !== 'issue_date')
    issues.push(issue('payment_terms.anchor', 'invalid'));
  if (
    terms.days != null &&
    (typeof terms.days !== 'number' ||
      !Number.isInteger(terms.days) ||
      terms.days < 0 ||
      terms.days > 3650)
  )
    issues.push(issue('payment_terms.days', 'invalid'));
  if (terms.due_date != null && !isDate(terms.due_date))
    issues.push(issue('payment_terms.due_date', 'invalid'));
  optionalText(terms.text, 'payment_terms.text', 2000, issues);
  let due = suppliedDue;
  if (
    kind === 'relative' &&
    terms.anchor === 'issue_date' &&
    typeof terms.days === 'number' &&
    isDate(input.issue_date) &&
    !issues.some(
      (i) => i.path.startsWith('payment_terms') && i.code === 'invalid',
    )
  ) {
    const date = new Date(input.issue_date + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() + terms.days);
    due = date.toISOString().slice(0, 10);
    if (!isDate(due)) issues.push(issue('due_date', 'invalid'));
  } else if (isDate(terms.due_date)) due = terms.due_date;
  if (suppliedDue && due && suppliedDue !== due)
    issues.push(issue('due_date', 'conflict'));
  // Diagnostics stay strict, persistence retains the entered partial structure.
  try {
    resolvePaymentTerms(
      terms,
      'finalization',
      input.issue_date,
      input.due_date,
    );
  } catch (error) {
    if (!(error instanceof RequiredFieldsError)) throw error;
    issues.push(
      ...error.fields.map((field) => ({ ...field, code: 'required' })),
    );
  }
  return { payment_terms: { ...terms } as DraftPaymentTerms, due_date: due };
}
const placeholder = (v: unknown) =>
  typeof v === 'string' &&
  /\[MONAT JAHR\]|\{\{[^}]*\}\}|\[(?:TODO|NAME|DATUM|KUNDE)\]/i.test(v);
const partyFields = ['name', 'street', 'zip', 'city', 'country'];
function checkParty(value: unknown, path: string, issues: FieldIssue[]) {
  const party = record(value) ?? {};
  for (const key of partyFields) {
    if (!nonblank(party[key])) issues.push(issue(`${path}.${key}`));
    else if (placeholder(party[key]))
      issues.push(issue(`${path}.${key}`, 'placeholder'));
  }
  if (nonblank(party.country) && !/^[A-Z]{2}$/.test(party.country))
    issues.push(issue(`${path}.country`, 'invalid'));
  if (path === 'seller_snapshot') {
    for (const [key, re] of [
      ['tax_number', TAX_NUMBER_RE],
      ['tax_id', VAT_ID_RE],
    ] as const) {
      const value = party[key];
      if (
        value !== undefined &&
        value !== null &&
        value !== '' &&
        (typeof value !== 'string' || !re.test(value))
      )
        issues.push(issue(`${path}.${key}`, 'invalid', 'format'));
    }
    for (const key of Object.keys(party)) {
      if (
        !['tax_number', 'tax_id'].includes(key) &&
        [
          'taxnumber',
          'taxid',
          'vatid',
          'vatnumber',
          'ustid',
          'ustidnr',
          'umsatzsteuerid',
          'steuernummer',
        ].includes(key.replace(/[^a-z0-9]/gi, '').toLowerCase()) &&
        party[key] !== '' &&
        party[key] !== null &&
        party[key] !== undefined
      )
        issues.push(issue(`${path}.${key}`, 'unsupported', 'format'));
    }
  }
}
function capture(issues: FieldIssue[], fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    if (!(error instanceof RequiredFieldsError)) throw error;
    issues.push(...error.fields);
  }
}
function itemFields(
  raw: unknown,
  stage: InvoiceStage,
  issues: FieldIssue[],
  exemptionReason?: string | null,
): DraftItem[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) {
    issues.push(
      issue(
        'items',
        raw == null || (Array.isArray(raw) && !raw.length)
          ? 'required'
          : 'invalid',
      ),
    );
    return [];
  }
  return raw.map((value, index) => {
    const it = { ...record(value) },
      path = `items.${index}`;
    if (!record(value)) issues.push(issue(path, 'invalid'));
    if (it.unit != null && (typeof it.unit !== 'string' || it.unit.length > 32))
      issues.push(issue(`${path}.unit`, 'invalid'));
    const effectiveReason = it.tax_exemption_reason || exemptionReason;
    optionalText(
      it.tax_exemption_reason,
      `${path}.tax_exemption_reason`,
      2000,
      issues,
    );
    const name = optionalText(it.name, `${path}.name`, 300, issues);
    const description =
      optionalText(it.description, `${path}.description`, 2000, issues) ?? '';
    if (!name && !description) issues.push(issue(`${path}.description`));
    if (!nonblank(it.unit, 32)) issues.push(issue(`${path}.unit`));
    if (stage !== 'template') {
      for (const key of ['name', 'description', 'unit'])
        if (placeholder(it[key]))
          issues.push(issue(`${path}.${key}`, 'placeholder'));
    }
    if (
      it.article_id !== undefined &&
      it.article_id !== null &&
      (typeof it.article_id !== 'string' || !isUUID(it.article_id))
    )
      issues.push(issue(`${path}.article_id`, 'invalid'));
    const qty =
      typeof it.quantity === 'string' || typeof it.quantity === 'number'
        ? String(it.quantity)
        : '';
    if (
      !/^[+]?(?:\d{1,8}(?:[.,]\d{0,4})?|[.,]\d{1,4})$/.test(qty) ||
      Number(qty.replace(',', '.')) <= 0 ||
      Number(qty.replace(',', '.')) > 99999999
    )
      issues.push(
        issue(
          `${path}.quantity`,
          it.quantity == null || it.quantity === '' ? 'required' : 'invalid',
        ),
      );
    let price: number | undefined;
    if (it.net_price != null) {
      if (
        typeof it.net_price !== 'number' ||
        !Number.isSafeInteger(it.net_price) ||
        it.net_price < 0
      )
        issues.push(issue(`${path}.net_price`, 'invalid'));
      else price = it.net_price;
    }
    if (it.net_price_eur != null && it.net_price_eur !== '') {
      try {
        const euro = toMinor(it.net_price_eur as string | number);
        if (euro < 0) throw new Error('negative');
        if (price !== undefined && price !== euro)
          issues.push(issue(`${path}.net_price_eur`, 'conflict'));
        else price = euro;
      } catch {
        issues.push(issue(`${path}.net_price_eur`, 'invalid'));
      }
    }
    if (
      price === undefined &&
      it.net_price == null &&
      (it.net_price_eur == null || it.net_price_eur === '')
    )
      issues.push(issue(`${path}.net_price`));
    const rate =
      typeof it.tax_rate === 'number' || typeof it.tax_rate === 'string'
        ? String(it.tax_rate)
        : '';
    if (!/^(?:0|7|19)(?:\.0{1,2})?$/.test(rate))
      issues.push(
        issue(
          `${path}.tax_rate`,
          it.tax_rate == null || it.tax_rate === '' ? 'required' : 'invalid',
        ),
      );
    const numericRate = Number(rate);
    if (rate !== '' && numericRate === 0 && !nonblank(effectiveReason, 2000))
      issues.push(issue(`${path}.tax_exemption_reason`));
    if (
      stage !== 'draft' &&
      rate !== '' &&
      numericRate !== 0 &&
      it.tax_exemption_reason !== undefined &&
      it.tax_exemption_reason !== null &&
      it.tax_exemption_reason !== ''
    )
      issues.push(issue(`${path}.tax_exemption_reason`, 'conflict'));
    const periods: Partial<RequiredItem> = {};
    if (stage === 'template') {
      for (const key of ['service_period_start', 'service_period_end'])
        if (it[key] !== undefined)
          issues.push(issue(`${path}.${key}`, 'forbidden'));
      capture(issues, () => {
        periods.service_period = validateTemplatePeriod(
          it.service_period,
          `${path}.service_period`,
        );
      });
    } else {
      for (const key of [
        'service_period_start',
        'service_period_end',
      ] as const) {
        if (!isDate(it[key]))
          issues.push(
            issue(
              `${path}.${key}`,
              it[key] === undefined || it[key] === null
                ? 'required'
                : 'invalid',
            ),
          );
        else periods[key] = it[key];
      }
      if (
        periods.service_period_start &&
        periods.service_period_end &&
        periods.service_period_start > periods.service_period_end
      )
        issues.push(issue(`${path}.service_period_end`, 'conflict'));
      if (it.service_period !== undefined)
        issues.push(issue(`${path}.service_period`, 'forbidden'));
    }
    return {
      name,
      discount: discountField(it.discount, `${path}.discount`, issues),
      article_id: typeof it.article_id === 'string' ? it.article_id : null,
      description,
      quantity:
        qty === ''
          ? null
          : qty
              .replace(',', '.')
              .replace(/^\+/, '')
              .replace(/^\./, '0.')
              .replace(/\.$/, ''),
      unit: typeof it.unit === 'string' ? it.unit : '',
      net_price: price ?? null,
      tax_rate: rate === '' ? null : String(numericRate),
      ...(nonblank(it.tax_exemption_reason)
        ? { tax_exemption_reason: it.tax_exemption_reason }
        : {}),
      ...periods,
    };
  });
}
function analyze(input: Record<string, unknown>, stage: InvoiceStage) {
  const issues: FieldIssue[] = [];
  if (
    stage === 'template' &&
    (typeof input.contact_id !== 'string' || !isUUID(input.contact_id))
  )
    issues.push(issue('contact_id'));
  if (!allowsMissingBuyer(input))
    checkParty(input.buyer_snapshot, 'buyer_snapshot', issues);
  if (stage !== 'template') {
    checkParty(input.seller_snapshot, 'seller_snapshot', issues);
    if (!isDate(input.issue_date))
      issues.push(
        issue('issue_date', input.issue_date == null ? 'required' : 'invalid'),
      );
    for (const key of [
      'valid_until',
      'due_date',
      'service_period_start',
      'service_period_end',
    ])
      if (input[key] != null && !isDate(input[key]))
        issues.push(issue(key, 'invalid'));
    if (
      isDate(input.service_period_start) &&
      isDate(input.service_period_end) &&
      input.service_period_start > input.service_period_end
    )
      issues.push(issue('service_period_end', 'conflict'));
    if (input.service_period_start != null && input.service_period_end == null)
      issues.push(issue('service_period_end'));
    if (input.service_period_end != null && input.service_period_start == null)
      issues.push(issue('service_period_start'));
    if (
      input.delivery_date !== undefined &&
      input.delivery_date !== null &&
      !isDate(input.delivery_date)
    )
      issues.push(issue('delivery_date', 'invalid'));
    if (placeholder(input.notes)) issues.push(issue('notes', 'placeholder'));
    if (
      input.buyer_reference !== undefined &&
      (typeof input.buyer_reference !== 'string' ||
        input.buyer_reference.length > 256)
    )
      issues.push(issue('buyer_reference', 'invalid'));
  } else {
    if (!nonblank(input.name, 200)) issues.push(issue('name'));
    for (const key of [
      'number',
      'issue_date',
      'due_date',
      'delivery_date',
      'seller_snapshot',
    ])
      if (input[key] !== undefined) issues.push(issue(key, 'forbidden'));
  }
  if (
    input.notes !== undefined &&
    (typeof input.notes !== 'string' || input.notes.length > 10000)
  )
    issues.push(issue('notes', 'invalid'));
  const settings = documentSettingsField(input.document_settings, issues);
  const recipient = recipientField(input.recipient, issues);
  if (stage !== 'template')
    issues.push(...timingIssues({ ...input, document_settings: settings }));
  const items = itemFields(
    stage === 'draft' || stage === 'template'
      ? input.items
      : effectivePeriods(input, input.items),
    stage,
    issues,
    settings?.tax_exemption_reason,
  );
  if (stage !== 'template' && Array.isArray(input.items)) {
    let missingHeaderTiming = false;
    input.items.forEach((value: unknown, index: number) => {
      const item = record(value);
      if (
        !item ||
        item.service_period_start != null ||
        item.service_period_end != null
      )
        return; // An explicit partial override keeps its own endpoint errors.
      const period = effectivePeriod(input, item);
      if (
        period.service_period_start != null &&
        period.service_period_end != null
      )
        return;
      for (let i = issues.length - 1; i >= 0; i--) {
        if (
          [
            `items.${index}.service_period_start`,
            `items.${index}.service_period_end`,
          ].includes(issues[i].path)
        )
          issues.splice(i, 1);
      }
      missingHeaderTiming = true;
    });
    if (
      missingHeaderTiming &&
      !settings?.service_timing &&
      input.delivery_date == null &&
      input.service_period_start == null &&
      input.service_period_end == null
    )
      issues.push({
        ...issue('document_settings.service_timing', 'required', 'product'),
        message:
          'Liefer-/Leistungszeitpunkt fehlt. Eine gemeinsame Angabe genügt: document_settings.service_timing.mode="date" mit delivery_date (YYYY-MM-DD), "range" mit service_period_start und service_period_end, "month" mit document_settings.service_timing.month (YYYY-MM) oder ausdrücklich "issue_date" für Leistung am Rechnungsdatum. Abweichende Positionen können eigene vollständige Zeiträume erhalten. Keine Angabe bestätigt einen Leistungsabschluss.',
      });
  }
  if (settings?.tax_regime && settings.tax_regime !== 'domestic') {
    items.forEach((item, index) => {
      if (item.tax_rate !== null && item.tax_rate !== '0')
        issues.push(issue(`items.${index}.tax_rate`, 'conflict'));
    });
  }
  let payment:
    | { payment_terms: DraftPaymentTerms | null; due_date: string | null }
    | undefined;
  capture(issues, () => {
    payment =
      stage === 'draft'
        ? draftPayment(input, issues)
        : resolvePaymentTerms(
            input.payment_terms,
            stage,
            input.issue_date,
            input.due_date,
          );
  });
  let totals: { [K in keyof InvoiceTotals]: number | null } = {
    net_total: null,
    tax_total: null,
    gross_total: null,
  };
  if (
    items.length &&
    items.every(hasAmounts) &&
    !issues.some(
      (i) =>
        i.code !== 'required' &&
        i.code !== 'placeholder' &&
        i.path.startsWith('items'),
    )
  ) {
    try {
      totals = computeTotals(items, settings?.discount);
      if (Object.values(totals).some((n) => !Number.isSafeInteger(n)))
        throw new Error('overflow');
    } catch (error) {
      const detail =
        error instanceof HttpException
          ? record(error.getResponse())
          : undefined;
      issues.push(
        issue(
          typeof detail?.path === 'string' ? detail.path : 'items',
          'invalid',
        ),
      );
    }
  }
  return {
    issues: [
      ...new Map(issues.map((i) => [i.path + ':' + i.code, i])).values(),
    ],
    items,
    payment,
    totals,
    settings,
    recipient,
  };
}
/** Read-only diagnostics for legacy UI. Never backfills or mutates the source. */
export function inspectRequiredFields(
  input: Record<string, unknown>,
  stage: InvoiceStage,
): FieldIssue[] {
  return analyze(
    stage === 'draft'
      ? { ...input, items: effectivePeriods(input, input.items) }
      : input,
    stage,
  ).issues;
}
function current(
  input: Record<string, unknown>,
  context: CurrentInvoiceContext,
  stage: 'template' | 'draft',
): { issues: FieldIssue[]; source: Record<string, unknown> } {
  const issues: FieldIssue[] = [];
  if (
    (stage === 'template' || input.contact_id != null) &&
    (!context.customer || input.contact_id !== context.customer_id)
  )
    issues.push(issue('contact_id', 'unavailable'));
  if (
    stage === 'draft' &&
    input.seller_contact_id != null &&
    (!context.seller ||
      !context.seller_id ||
      (input.seller_contact_id !== undefined &&
        input.seller_contact_id !== context.seller_id))
  )
    issues.push(issue('seller_contact_id', 'unavailable'));
  for (const [key, value] of [
    ['buyer_snapshot', context.customer],
    ['seller_snapshot', context.seller],
  ] as const) {
    if (stage === 'template' && key === 'seller_snapshot') continue;
    if (input[key] !== undefined && !isDeepStrictEqual(input[key], value ?? {}))
      issues.push(issue(key, 'conflict'));
  }
  return {
    issues,
    source: {
      ...input,
      buyer_snapshot:
        stage === 'draft' && record(input.recipient)
          ? { ...context.customer, ...record(input.recipient) }
          : context.customer,
      ...(stage === 'draft' ? { seller_snapshot: context.seller } : {}),
    },
  };
}
export function prepareTemplate(
  input: Record<string, unknown>,
  context: CurrentInvoiceContext,
): PreparedTemplate {
  const { source, issues } = current(input, context, 'template');
  const result = analyze(source, 'template');
  if (issues.length || result.issues.length)
    throw new RequiredFieldsError('template', [...issues, ...result.issues]);
  return {
    name: source.name as string,
    contact_id: source.contact_id as string,
    buyer_snapshot: structuredClone(context.customer!),
    notes: (source.notes as string | undefined) ?? '',
    items: result.items as RequiredItem[],
    payment_terms: result.payment!.payment_terms as PaymentTerms,
  };
}
export function prepareDraft(
  input: Record<string, unknown>,
  context: CurrentInvoiceContext,
): PreparedDraft {
  const { source, issues } = current(input, context, 'draft');
  for (const key of [
    'number',
    'pending_tax',
    'completed_single_period_confirmed',
  ])
    if (input[key] !== undefined) issues.push(issue(key, 'forbidden'));
  const result = analyze(source, 'draft');
  const invalid = result.issues.filter(
    (field) => !['required', 'placeholder'].includes(field.code),
  );
  result.items.forEach((item, index) => {
    if (item.net_price !== null && item.quantity !== null) {
      try {
        invoiceLineNet(item.net_price, item.quantity, item.discount);
      } catch {
        invalid.push(issue(`items.${index}`, 'invalid'));
      }
    }
  });
  if (issues.length || invalid.length)
    throw new RequiredFieldsError('draft', [...issues, ...invalid]);
  return {
    document_settings: result.settings,
    recipient: result.recipient,
    contact_id: (source.contact_id as string | undefined) ?? null,
    seller_contact_id: context.seller_id ?? null,
    seller_snapshot: structuredClone(context.seller ?? {}),
    buyer_snapshot: {
      ...structuredClone(context.customer!),
      ...(result.recipient ?? {}),
      ...(nonblank(input.buyer_reference, 256)
        ? { buyer_reference: input.buyer_reference }
        : {}),
    },
    notes: (source.notes as string | undefined) ?? '',
    issue_date: (source.issue_date as string | undefined) ?? null,
    valid_until: (source.valid_until as string | undefined) ?? null,
    ...result.payment!,
    ...(isDate(source.service_period_start)
      ? { service_period_start: source.service_period_start }
      : {}),
    ...(isDate(source.service_period_end)
      ? { service_period_end: source.service_period_end }
      : {}),
    items: result.items,
    ...result.totals,
    ...(isDate(source.delivery_date)
      ? { delivery_date: source.delivery_date }
      : {}),
  };
}
/** Item arrays and structured terms replace as a whole. Undefined is omission; null is explicit. */
export function mergeDraftUpdate(
  previous: Record<string, unknown>,
  patch: Record<string, unknown>,
  context: CurrentInvoiceContext,
): PreparedDraft {
  const merged = {
    ...previous,
    ...Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    ),
  };
  for (const key of [
    'number',
    'pending_tax',
    'completed_single_period_confirmed',
  ])
    if (patch[key] === undefined) delete merged[key];
  for (const key of ['seller_snapshot', 'buyer_snapshot'])
    if (patch[key] === undefined) delete merged[key];
  if (
    patch.due_date === undefined &&
    (patch.issue_date !== undefined || patch.payment_terms !== undefined)
  )
    delete merged.due_date;
  if (patch.items === undefined && Array.isArray(merged.items))
    merged.items = merged.items.map((value) => {
      const it = { ...record(value) };
      delete it.net_price_eur;
      return it;
    });
  if (
    patch.buyer_reference === undefined &&
    previous.contact_id === merged.contact_id
  )
    merged.buyer_reference = record(previous.buyer_snapshot)?.buyer_reference;
  const method = record(previous.seller_snapshot)?.tax_method;
  let checkedContext = context;
  if (
    context.seller &&
    context.seller.tax_method === undefined &&
    previous.seller_contact_id === context.seller_id &&
    method !== undefined
  ) {
    if (typeof method !== 'string' || !['soll', 'ist'].includes(method))
      fail('draft', 'seller_snapshot.tax_method');
    checkedContext = {
      ...context,
      seller: { ...context.seller, tax_method: method },
    };
  }
  return prepareDraft(merged, checkedContext);
}
export function copyTemplateToDraft(
  source: Record<string, unknown>,
  request: Record<string, unknown>,
  context: CurrentInvoiceContext,
): PreparedDraft {
  const reusable = { ...source };
  delete reusable.buyer_snapshot;
  const template = prepareTemplate(reusable, context);
  // Validate the explicit selection even when every line uses caller-supplied dates.
  resolveMonthPeriod(request.month, { kind: 'month', offset: 0 });
  const month = request.month as string;
  const monthLabel = (value: string) =>
    [
      'Januar',
      'Februar',
      'März',
      'April',
      'Mai',
      'Juni',
      'Juli',
      'August',
      'September',
      'Oktober',
      'November',
      'Dezember',
    ][Number(value.slice(5, 7)) - 1] +
    ' ' +
    value.slice(0, 4);
  const label = monthLabel(month);
  if (
    request.service_periods !== undefined &&
    (!Array.isArray(request.service_periods) ||
      request.service_periods.length !== template.items.length)
  )
    fail('draft', 'service_periods');
  const overrides = request.service_periods as unknown[] | undefined;
  const items = template.items.map((it, index) => {
    const { service_period, ...line } = it;
    const chosen = overrides?.[index];
    if (chosen !== undefined && !record(chosen))
      fail('draft', `service_periods.${index}`);
    const period =
      record(chosen) ??
      (service_period?.kind === 'month'
        ? resolveMonthPeriod(month, service_period)
        : {});
    if (
      Object.keys(period).some(
        (key) => !['service_period_start', 'service_period_end'].includes(key),
      )
    )
      fail('draft', `service_periods.${index}`);
    const start = record(period)?.service_period_start,
      end = record(period)?.service_period_end;
    const lineLabel =
      isDate(start) && isDate(end) && start.slice(0, 7) === end.slice(0, 7)
        ? monthLabel(start)
        : label;
    return {
      ...line,
      ...period,
      name: line.name?.replaceAll('[MONAT JAHR]', lineLabel) ?? null,
      description: line.description.replaceAll('[MONAT JAHR]', lineLabel),
    };
  });
  const draft = prepareDraft(
    {
      contact_id: template.contact_id,
      seller_contact_id: request.seller_contact_id,
      issue_date: request.issue_date,
      payment_terms:
        request.payment_terms === undefined
          ? template.payment_terms
          : request.payment_terms,
      due_date: request.due_date,
      notes: template.notes.replaceAll('[MONAT JAHR]', label),
      items,
      ...(request.delivery_date === undefined
        ? {}
        : { delivery_date: request.delivery_date }),
    },
    context,
  );
  const required = analyze(draft, 'finalization').issues;
  if (required.length) throw new RequiredFieldsError('draft', required);
  return draft;
}
/** Caller supplies its real format/business-case policy; this function never grants a tax exception. */
export function recheckInvoice(
  source: Record<string, unknown>,
  stage: 'finalization' | 'send',
  options: {
    channel?: 'email' | 'download';
    to?: unknown;
    authoritative?: (snapshot: Record<string, unknown>) => void;
  },
): void {
  const analysis = analyze(source, stage);
  const issues = analysis.issues;
  if (!issues.some((i) => i.path.startsWith('items'))) {
    for (const key of ['net_total', 'tax_total', 'gross_total'] as const) {
      const value = source[key];
      const actual =
        typeof value === 'string' && /^\d+$/.test(value)
          ? Number(value)
          : value;
      if (
        typeof actual !== 'number' ||
        !Number.isSafeInteger(actual) ||
        actual !== analysis.totals[key]
      )
        issues.push(issue(key, 'conflict'));
    }
  }
  const pending = record(source.pending_tax);
  if (
    pending &&
    pending.service_scope !== 'monthly_services' &&
    pending.mode !== 'owner_force' &&
    Array.isArray(source.items)
  ) {
    if (pending.completed_single_period_confirmed !== true)
      issues.push(
        issue('pending_tax.completed_single_period_confirmed', 'required'),
      );
    source.items.forEach((value: unknown, index: number) => {
      const it = {
        ...record(value),
        ...effectivePeriod(source, record(value) ?? {}),
      };
      for (const key of ['service_period_start', 'service_period_end'] as const)
        if (it?.[key] !== pending[key])
          issues.push(issue(`items.${index}.${key}`, 'conflict'));
    });
  }
  if (stage === 'send' && options.channel === 'email') {
    const recipient =
      options.to === undefined
        ? record(source.buyer_snapshot)?.email
        : options.to;
    if (
      typeof recipient !== 'string' ||
      recipient !== recipient.trim() ||
      !isEmail(recipient) ||
      recipient.length > 254
    )
      issues.push(issue('to', 'required'));
  }
  if (!options.authoritative)
    issues.push(issue('format', 'required', 'format'));
  if (
    stage === 'send' &&
    !['email', 'download'].includes(options.channel ?? '')
  )
    issues.push(issue('channel', 'required'));
  if (issues.length) throw new RequiredFieldsError(stage, issues);
  try {
    options.authoritative?.(source);
  } catch (error) {
    if (
      error instanceof HttpException &&
      record(error.getResponse())?.error === 'missing_seller_tax_id'
    ) {
      throw new RequiredFieldsError(stage, [
        {
          ...issue('seller_snapshot.tax_number', 'required', 'legal'),
          message:
            'Bitte die erteilte Steuernummer oder USt-IdNr. angeben oder einen tatsächlich unterstützten Sonderweg wählen.',
        },
      ]);
    }
    throw error;
  }
}
