import { UnprocessableEntityException } from '@nestjs/common';

export type InvoiceStage = 'template' | 'draft' | 'finalization' | 'send';
export interface FieldIssue {
  path: string;
  code: string;
  message: string;
  requirement: 'product' | 'legal' | 'format';
}
export class RequiredFieldsError extends UnprocessableEntityException {
  constructor(
    readonly stage: InvoiceStage,
    readonly fields: FieldIssue[],
  ) {
    super({ error: 'invoice_required_fields', stage, fields });
  }
}
export function issue(
  path: string,
  code = 'required',
  requirement: FieldIssue['requirement'] = 'product',
): FieldIssue {
  const messages: Record<string, string> = {
    required: 'Bitte vollständig angeben.',
    invalid: 'Bitte einen gültigen Wert angeben.',
    conflict: 'Die Angaben widersprechen einander.',
    forbidden: 'Dieses Feld ist in dieser Stufe nicht zulässig.',
    unavailable:
      'Der Kontakt ist nicht als eigener Kunde bzw. Aussteller verfügbar.',
    placeholder:
      'Bitte den Platzhalter durch die tatsächliche Angabe ersetzen.',
    unsupported: 'Dieser Fall wird in diesem Rechnungsweg nicht unterstützt.',
  };
  return {
    path,
    code,
    message:
      code === 'required' && /(?:^|\.)service_period_(?:start|end)$/.test(path)
        ? `Bitte ${path.endsWith('start') ? 'Beginn' : 'Ende'} des Leistungszeitraums unter ${path} als YYYY-MM-DD angeben; Beginn darf nicht nach Ende liegen.`
        : code === 'required' && path === 'delivery_date'
          ? 'Für Leistungsdatum bitte delivery_date als YYYY-MM-DD angeben oder unter document_settings.service_timing einen anderen Zeitmodus wählen.'
          : code === 'required' &&
              path === 'document_settings.service_timing.month'
            ? 'Für Leistungsmonat bitte document_settings.service_timing.month als YYYY-MM angeben (z. B. 2026-10).'
            : (messages[code] ?? messages.invalid),
    requirement,
  };
}
export function fail(
  stage: InvoiceStage,
  path: string,
  code = 'invalid',
): never {
  throw new RequiredFieldsError(stage, [issue(path, code)]);
}
export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
export function nonblank(value: unknown, max = 4000): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= max &&
    ![...value].some(
      (c) => c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0)),
    )
  );
}
export function isDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= '0001-01-01' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
