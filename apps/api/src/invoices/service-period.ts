/** Only explicit input can supply a period. An incomplete override never borrows the other endpoint. */
export interface ServicePeriodInput {
  delivery_date?: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
}
export function effectivePeriod(
  header: ServicePeriodInput,
  item: ServicePeriodInput,
): ServicePeriodInput {
  if (item.service_period_start != null || item.service_period_end != null)
    return {
      service_period_start: item.service_period_start ?? null,
      service_period_end: item.service_period_end ?? null,
    };
  if (header.service_period_start != null || header.service_period_end != null)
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
