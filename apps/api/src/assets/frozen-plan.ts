import type { ScheduleRow } from './depreciation';

/** Validate the stored basis without recalculating historical schedules. */
export function validatedFrozenPlan(input: {
  cost: unknown;
  basisAmount: unknown;
  basisYear: unknown;
  planSnapshot: unknown;
  disposalYear: unknown;
}): ScheduleRow[] | null {
  const plan = input.planSnapshot;
  if (!Array.isArray(plan) || !plan.length || input.disposalYear != null)
    return null;
  let value = Number(input.basisAmount);
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value !== Number(input.cost)
  )
    return null;
  let year = Number(input.basisYear);
  for (const item of plan as ScheduleRow[]) {
    if (
      !item ||
      !Number.isInteger(item.year) ||
      item.year !== year ||
      !Number.isSafeInteger(item.amount) ||
      item.amount < 0 ||
      item.bookValueStart !== value ||
      item.bookValueEnd !== value - item.amount ||
      item.bookValueEnd < 0
    )
      return null;
    value = item.bookValueEnd;
    year++;
  }
  return value === 0 ? (plan as ScheduleRow[]) : null;
}
