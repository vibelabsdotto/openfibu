import { isEmail, isUUID } from 'class-validator';
import { HttpException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { toMinor } from '../../money';
import { computeTotals, type InvoiceTotals } from '../invoice-math';
import { TAX_NUMBER_RE, VAT_ID_RE } from '../pdf-invoice-policy';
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
export interface PreparedDraft extends InvoiceTotals, Record<string, unknown> {
  contact_id: string;
  seller_contact_id: string;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  notes: string;
  issue_date: string;
  due_date: string | null;
  delivery_date?: string;
  payment_terms: PaymentTerms;
  items: RequiredItem[];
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
): RequiredItem[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) {
    issues.push(issue('items', 'required'));
    return [];
  }
  return raw.map((value, index) => {
    const it = record(value) ?? {},
      path = `items.${index}`;
    for (const key of ['description', 'unit']) {
      if (!nonblank(it[key], key === 'description' ? 2000 : 32))
        issues.push(issue(`${path}.${key}`));
      else if (stage !== 'template' && placeholder(it[key]))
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
          it.quantity === undefined ? 'required' : 'invalid',
        ),
      );
    let price: number | undefined;
    if (it.net_price !== undefined) {
      if (
        typeof it.net_price !== 'number' ||
        !Number.isSafeInteger(it.net_price) ||
        it.net_price < 0
      )
        issues.push(issue(`${path}.net_price`, 'invalid'));
      else price = it.net_price;
    }
    if (it.net_price_eur !== undefined) {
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
    if (it.net_price === undefined && it.net_price_eur === undefined)
      issues.push(issue(`${path}.net_price`));
    const rate =
      typeof it.tax_rate === 'number' || typeof it.tax_rate === 'string'
        ? String(it.tax_rate)
        : '';
    if (!/^(?:0|7|19)(?:\.0{1,2})?$/.test(rate))
      issues.push(
        issue(
          `${path}.tax_rate`,
          it.tax_rate === undefined ? 'required' : 'invalid',
        ),
      );
    const numericRate = Number(rate);
    if (
      rate !== '' &&
      numericRate === 0 &&
      !nonblank(it.tax_exemption_reason, 2000)
    )
      issues.push(issue(`${path}.tax_exemption_reason`));
    if (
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
      article_id: typeof it.article_id === 'string' ? it.article_id : null,
      description: it.description as string,
      quantity: qty.replace(',', '.'),
      unit: it.unit as string,
      net_price: price as number,
      tax_rate: String(numericRate),
      ...(numericRate === 0 && nonblank(it.tax_exemption_reason)
        ? { tax_exemption_reason: it.tax_exemption_reason }
        : {}),
      ...periods,
    };
  });
}
function analyze(input: Record<string, unknown>, stage: InvoiceStage) {
  const issues: FieldIssue[] = [];
  if (typeof input.contact_id !== 'string' || !isUUID(input.contact_id))
    issues.push(issue('contact_id'));
  checkParty(input.buyer_snapshot, 'buyer_snapshot', issues);
  if (stage !== 'template') {
    checkParty(input.seller_snapshot, 'seller_snapshot', issues);
    if (!isDate(input.issue_date)) issues.push(issue('issue_date'));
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
  const items = itemFields(input.items, stage, issues);
  let payment: ReturnType<typeof resolvePaymentTerms> | undefined;
  capture(issues, () => {
    payment = resolvePaymentTerms(
      input.payment_terms,
      stage,
      input.issue_date,
      input.due_date,
    );
  });
  let totals: InvoiceTotals = { net_total: 0, tax_total: 0, gross_total: 0 };
  if (!issues.some((i) => i.path.startsWith('items'))) {
    try {
      totals = computeTotals(items);
      if (Object.values(totals).some((n) => !Number.isSafeInteger(n)))
        throw new Error('overflow');
    } catch {
      issues.push(issue('items', 'invalid'));
    }
  }
  return {
    issues: [
      ...new Map(issues.map((i) => [i.path + ':' + i.code, i])).values(),
    ],
    items,
    payment,
    totals,
  };
}
/** Read-only diagnostics for legacy UI. Never backfills or mutates the source. */
export function inspectRequiredFields(
  input: Record<string, unknown>,
  stage: InvoiceStage,
): FieldIssue[] {
  return analyze(input, stage).issues;
}
function current(
  input: Record<string, unknown>,
  context: CurrentInvoiceContext,
  stage: 'template' | 'draft',
): { issues: FieldIssue[]; source: Record<string, unknown> } {
  const issues: FieldIssue[] = [];
  if (!context.customer || input.contact_id !== context.customer_id)
    issues.push(issue('contact_id', 'unavailable'));
  if (
    stage === 'draft' &&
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
    if (input[key] !== undefined && !isDeepStrictEqual(input[key], value))
      issues.push(issue(key, 'conflict'));
  }
  return {
    issues,
    source: {
      ...input,
      buyer_snapshot: context.customer,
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
    items: result.items,
    payment_terms: result.payment!.payment_terms,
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
  if (issues.length || result.issues.length)
    throw new RequiredFieldsError('draft', [...issues, ...result.issues]);
  return {
    contact_id: source.contact_id as string,
    seller_contact_id: context.seller_id!,
    seller_snapshot: structuredClone(context.seller!),
    buyer_snapshot: {
      ...structuredClone(context.customer!),
      ...(nonblank(input.buyer_reference, 256)
        ? { buyer_reference: input.buyer_reference }
        : {}),
    },
    notes: (source.notes as string | undefined) ?? '',
    issue_date: source.issue_date as string,
    ...result.payment!,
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
      description: line.description.replaceAll('[MONAT JAHR]', lineLabel),
    };
  });
  return prepareDraft(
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
  if (pending && Array.isArray(source.items)) {
    if (pending.completed_single_period_confirmed !== true)
      issues.push(
        issue('pending_tax.completed_single_period_confirmed', 'required'),
      );
    source.items.forEach((value: unknown, index: number) => {
      const it = record(value);
      for (const key of ['service_period_start', 'service_period_end'])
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
