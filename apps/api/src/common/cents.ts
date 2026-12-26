import { BadRequestException } from '@nestjs/common';
import { formatDe, formatPlain, roundMinor } from '../money';

const CENT = 100;
/** The journal holds whole cents. Unit prices of invoice items keep four
 * decimals; their line totals are rounded before anything is booked. */
export const isWholeCents = (minor: number): boolean => minor % CENT === 0;

export function assertWholeCents(minor: number, field: string): number {
  if (isWholeCents(minor)) return minor;
  throw new BadRequestException({
    error: 'amount_not_in_cents',
    field,
    message: `Gebucht wird in ganzen Cent. ${formatDe(minor, 4)} hat mehr als zwei Nachkommastellen. Bitte gerundet angeben, zum Beispiel ${formatDe(roundMinor(minor))}.`,
    suggested_amount_eur: formatPlain(roundMinor(minor)),
  });
}
