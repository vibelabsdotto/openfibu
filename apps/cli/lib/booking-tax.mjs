import { UsageError } from './client.mjs';

export const BOOKING_TAX_HELP = `--tax-category non-taxable-capital: ausschließlich nicht umsatzsteuerbare Kapitalentstehung, kein steuerfreier oder mit 0 % besteuerter Umsatz. Nur type entry, EUR, SKR04 Soll 1298 an Haben 2900, --tax-rate 0 und --tax-amount 0. --coa und --counter-coa sind die unveränderten Konto-IDs des eigenen Mandanten; die API prüft Rahmen, Konten und vorhandene Entwurfswerte.
Die spätere Einzahlung, Soll 1800 an Haben 1298, bleibt payment. Ein Bankkopf erfasst die Bankbewegung; nur seine festgeschriebene verknüpfte Entry-Kontierung wirkt im Hauptbuch. Keine zusätzliche freie Zahlungsbuchung.
Ungeklärte Nullsteuerfälle bleiben exempt-review. Keine Ableitung aus 0 %, Betrag oder Konten. Widersprüchliche Steuerwerte werden abgewiesen, nicht genullt. Beleg-, Journal- und Periodenprüfungen bleiben verbindlich. Eine Erfassungsrichtlinie ist optional und kein UStVA-Blocker.`;

/** Check only explicit contradictions, without fetching accounts or rewriting inputs. */
export function validateCapitalBooking(body) {
  if (body.tax_category !== 'non-taxable-capital') return;
  if (body.type !== undefined && body.type !== 'entry') throw new UsageError('--tax-category non-taxable-capital erlaubt nur --type entry, keinen Bankkopf');
  if (body.currency !== undefined && body.currency !== 'EUR') throw new UsageError('--tax-category non-taxable-capital erlaubt nur --currency EUR');
  for (const [field, flag] of [['tax_rate', 'tax-rate'], ['tax_amount_eur', 'tax-amount']]) {
    const value = body[field];
    // Inspect decimal digits, not rounded minor units or floating-point numbers.
    // Even a nonzero fraction below SCALE=4 conflicts with explicit zero tax.
    if (value !== undefined && !/^[+-]?(?:0+(?:[.,]0*)?|[.,]0+)$/.test(value)) {
      throw new UsageError(`--tax-category non-taxable-capital verlangt --${flag} 0; widersprüchliche Steuerwerte werden nicht genullt`);
    }
  }
}

/** Show only the producer's classification; missing/unknown categories stay explicit. */
export function bookingTaxLabel(booking) {
  const category = booking?.tax_category;
  const labels = {
    'non-taxable-capital': 'Kapitalentstehung, nicht umsatzsteuerbar',
    payment: 'Zahlung',
    'exempt-review': 'Ungeklärte Zuordnung',
  };
  const label = (value) => Object.hasOwn(labels, value) ? `${labels[value]} [${value}]` : value || 'Nicht angegeben';
  const original = label(category);
  if (!booking?.capital_classification_id) return original;
  return `${label(booking.effective_tax_category)}. Ursprünglich: ${original}. Entscheidung: ${booking.capital_classification_id}`;
}
