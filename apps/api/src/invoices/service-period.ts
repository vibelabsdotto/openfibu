import {
  isDate,
  issue,
  record,
  type FieldIssue,
} from './required-fields/errors';

export interface ServiceTiming {
  mode: 'date' | 'range' | 'month' | 'issue_date';
  month?: string | null;
}
/** Precision is explicit; calendar boundaries are computational, not completion evidence. */
export function serviceTimingField(
  value: unknown,
  issues: FieldIssue[],
): ServiceTiming | null {
  const path = 'document_settings.service_timing';
  if (value == null) return null;
  const timing = record(value);
  if (!timing) {
    issues.push(issue(path, 'invalid'));
    return null;
  }
  for (const key of Object.keys(timing))
    if (!['mode', 'month'].includes(key))
      issues.push(issue(`${path}.${key}`, 'forbidden'));
  if (!['date', 'range', 'month', 'issue_date'].includes(String(timing.mode)))
    issues.push(issue(`${path}.mode`, 'invalid'));
  if (
    timing.month != null &&
    (typeof timing.month !== 'string' || !isDate(`${timing.month}-01`))
  )
    issues.push(issue(`${path}.month`, 'invalid'));
  if (timing.mode !== 'month' && timing.month != null)
    issues.push(issue(`${path}.month`, 'conflict'));
  return {
    mode: timing.mode as ServiceTiming['mode'],
    ...(timing.month !== undefined
      ? { month: timing.month as string | null }
      : {}),
  };
}
export interface ServicePeriodInput {
  issue_date?: string | null;
  document_settings?: { service_timing?: ServiceTiming | null } | null;
  delivery_date?: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
}
export function timingIssues(header: ServicePeriodInput): FieldIssue[] {
  const timing = header.document_settings?.service_timing;
  if (!timing) return [];
  const issues: FieldIssue[] = [];
  if (timing.mode !== 'date' && header.delivery_date != null)
    issues.push(issue('delivery_date', 'conflict'));
  if (timing.mode !== 'range') {
    for (const key of ['service_period_start', 'service_period_end'] as const)
      if (header[key] != null) issues.push(issue(key, 'conflict'));
  }
  const required =
    timing.mode === 'date'
      ? ['delivery_date']
      : timing.mode === 'range'
        ? ['service_period_start', 'service_period_end']
        : timing.mode === 'issue_date'
          ? ['issue_date']
          : [];
  for (const key of required)
    if (!header[key as keyof ServicePeriodInput]) issues.push(issue(key));
  if (timing.mode === 'month' && !timing.month)
    issues.push(issue('document_settings.service_timing.month'));
  return issues;
}
/** An incomplete item override never borrows the other endpoint. */
export function effectivePeriod(
  header: ServicePeriodInput,
  item: ServicePeriodInput,
): ServicePeriodInput {
  if (item.service_period_start != null || item.service_period_end != null)
    return {
      service_period_start: item.service_period_start ?? null,
      service_period_end: item.service_period_end ?? null,
    };
  const timing = header.document_settings?.service_timing;
  if (timing?.mode === 'month') {
    if (!timing.month || !isDate(`${timing.month}-01`))
      return { service_period_start: null, service_period_end: null };
    const start = `${timing.month}-01`;
    const end = new Date(start + 'T12:00:00Z');
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    return {
      service_period_start: start,
      service_period_end: end.toISOString().slice(0, 10),
    };
  }
  if (timing?.mode === 'issue_date')
    return {
      service_period_start: header.issue_date ?? null,
      service_period_end: header.issue_date ?? null,
    };
  if (
    timing?.mode === 'range' ||
    (!timing &&
      (header.service_period_start != null ||
        header.service_period_end != null))
  )
    return {
      service_period_start: header.service_period_start ?? null,
      service_period_end: header.service_period_end ?? null,
    };
  return {
    service_period_start: header.delivery_date ?? null,
    service_period_end: header.delivery_date ?? null,
  };
}
export function effectivePeriods(
  header: ServicePeriodInput,
  items: unknown,
): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? { ...item, ...effectivePeriod(header, item) }
      : item,
  );
}
