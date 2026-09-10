import { fail, isDate, nonblank, record, type InvoiceStage } from './errors';

export type PaymentTerms =
  | { kind: 'relative'; anchor: 'issue_date'; days: number; text?: string }
  | { kind: 'fixed'; due_date: string; text?: string }
  | { kind: 'custom'; text: string; due_date?: string };
export type TemplatePeriod =
  { kind: 'month'; offset: number } | { kind: 'explicit' };
export interface ServicePeriod {
  service_period_start: string;
  service_period_end: string;
}

export function resolvePaymentTerms(
  value: unknown,
  stage: InvoiceStage,
  issueDate?: unknown,
  suppliedDue?: unknown,
): { payment_terms: PaymentTerms; due_date: string | null } {
  const terms = record(value);
  if (!terms) fail(stage, 'payment_terms', 'required');
  const kind = terms.kind;
  const keys =
    kind === 'relative'
      ? ['kind', 'anchor', 'days', 'text']
      : ['kind', 'due_date', 'text'];
  for (const key of Object.keys(terms))
    if (!keys.includes(key)) fail(stage, `payment_terms.${key}`, 'forbidden');
  if (terms.text !== undefined && !nonblank(terms.text, 2000))
    fail(stage, 'payment_terms.text');
  if (stage !== 'template' && !isDate(issueDate)) fail(stage, 'issue_date');
  let due: string | null = null;
  if (kind === 'relative') {
    if (terms.anchor !== 'issue_date') fail(stage, 'payment_terms.anchor');
    if (
      typeof terms.days !== 'number' ||
      !Number.isInteger(terms.days) ||
      terms.days < 0 ||
      terms.days > 3650
    )
      fail(stage, 'payment_terms.days');
    if (stage !== 'template') {
      const date = new Date((issueDate as string) + 'T12:00:00Z');
      date.setUTCDate(date.getUTCDate() + terms.days);
      due = date.toISOString().slice(0, 10);
      if (!isDate(due)) fail(stage, 'due_date');
    }
  } else if (kind === 'fixed' || kind === 'custom') {
    if (kind === 'fixed' && stage === 'template')
      fail(stage, 'payment_terms.kind', 'forbidden');
    if (kind === 'custom' && !nonblank(terms.text, 2000))
      fail(stage, 'payment_terms.text', 'required');
    if (stage === 'template' && terms.due_date !== undefined)
      fail(stage, 'payment_terms.due_date', 'forbidden');
    if (kind === 'fixed' || terms.due_date !== undefined) {
      if (!isDate(terms.due_date)) fail(stage, 'payment_terms.due_date');
      due = terms.due_date;
    }
  } else fail(stage, 'payment_terms.kind');
  if (suppliedDue !== undefined && suppliedDue !== due)
    fail(stage, 'due_date', 'conflict');
  return { payment_terms: { ...terms } as PaymentTerms, due_date: due };
}

export function validateTemplatePeriod(
  value: unknown,
  path: string,
): TemplatePeriod {
  const rule = record(value);
  if (!rule) fail('template', path, 'required');
  if (rule.kind === 'explicit' && Object.keys(rule).length === 1)
    return { kind: 'explicit' };
  if (
    rule.kind !== 'month' ||
    typeof rule.offset !== 'number' ||
    !Number.isInteger(rule.offset) ||
    Math.abs(rule.offset) > 120 ||
    Object.keys(rule).some((k) => !['kind', 'offset'].includes(k))
  )
    fail('template', path);
  return { kind: 'month', offset: rule.offset };
}
export function resolveMonthPeriod(
  month: unknown,
  value: unknown,
): ServicePeriod {
  if (
    typeof month !== 'string' ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    month < '0001-01'
  )
    fail('draft', 'month');
  const rule = validateTemplatePeriod(value, 'service_period');
  if (rule.kind !== 'month') fail('draft', 'service_period', 'required');
  const start = new Date(month + '-01T12:00:00Z');
  start.setUTCMonth(start.getUTCMonth() + rule.offset);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  end.setUTCDate(0);
  const service_period_start = start.toISOString().slice(0, 10),
    service_period_end = end.toISOString().slice(0, 10);
  if (!isDate(service_period_start) || !isDate(service_period_end))
    fail('draft', 'month');
  return { service_period_start, service_period_end };
}
