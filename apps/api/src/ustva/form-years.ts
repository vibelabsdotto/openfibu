import { ConflictException } from '@nestjs/common';

/**
 * Jahre, für die ein amtliches Vordruckmuster USt 1 A vorliegt und OpenFibu
 * die Kennzahlen geprüft hat (`official-form-<Jahr>.ts`). Ein neues Jahr kommt
 * erst mit BMF-Schreiben und eigener Formularzuordnung hinzu; Kennzahlen und
 * Rundungen werden nie aus dem Vorjahr übernommen.
 */
export const USTVA_FORM_YEARS = ['2026'] as const;

/**
 * Letzte Prüfung, ob ein amtliches Muster für ein späteres Jahr vorliegt:
 * BMF-Liste „BMF-Schreiben / Allgemeines“ (Umsatzsteuer) ohne USt 1 A 2027,
 * ELSTER-Veröffentlichungstermine (Stand 10.07.2026) ohne UStVA 2027.
 * Das Muster 2026 kam mit BMF-Schreiben vom 29.12.2025.
 */
export const USTVA_FORM_CHECKED_AT = '2026-10-18';

const PERIOD = /^(\d{4})-(?:0[1-9]|1[0-2]|Q[1-4])$/;

/**
 * Sperrt formal gültige Zeiträume eines späteren Jahres ausdrücklich mit
 * `official_form_unavailable` und dem maschinenlesbaren Grund
 * `official_form_<Jahr>_unavailable`. Unbekannte Formate und frühere Jahre
 * lässt die Funktion unverändert an die bestehende `bad_period`-Prüfung durch.
 */
export function assertUstvaFormYear(period: string): void {
  const year = PERIOD.exec(period)?.[1];
  const latest = USTVA_FORM_YEARS[USTVA_FORM_YEARS.length - 1];
  if (!year || !latest || year <= latest) return;
  throw new ConflictException({
    error: 'official_form_unavailable',
    reason: `official_form_${year}_unavailable`,
    year,
    supported_years: [...USTVA_FORM_YEARS],
    checked_at: USTVA_FORM_CHECKED_AT,
    message: `Für ${year} liegt noch kein amtliches Vordruckmuster USt 1 A vor. Die Umsatzsteuer-Voranmeldung ${year} bleibt gesperrt, bis das BMF das Muster bekannt gibt und OpenFibu die Kennzahlen dafür geprüft hat.`,
  });
}
