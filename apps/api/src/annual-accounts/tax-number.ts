import { textOf, type Answers } from './questions';

/** Per state the first digits of the uniform federal number and the digit that
 * only the printed number begins with. */
const STATES: Readonly<Record<string, readonly [first: string, own: string]>> =
  {
    BW: ['28', ''],
    BY: ['9', ''],
    BE: ['11', ''],
    BB: ['30', '0'],
    HB: ['24', ''],
    HH: ['22', ''],
    HE: ['26', '0'],
    MV: ['40', '0'],
    NI: ['23', ''],
    NW: ['5', ''],
    RP: ['27', ''],
    SL: ['10', '0'],
    SN: ['32', '2'],
    ST: ['31', '1'],
    SH: ['21', ''],
    TH: ['41', '1'],
  };
const UNIFORM = /^\d{4}0\d{8}$/;

/** The number on the notice as the 13 digits ELSTER expects: four digits for
 * the tax office, a 0 and the rest. '' if it does not fit the state. */
export function elsterTaxNumber(printed: string, state: string | null): string {
  const digits = printed.replace(/[/ ]/g, '');
  if (UNIFORM.test(digits)) return digits;
  const [first, own] = STATES[state ?? ''] ?? [];
  if (first === undefined || !digits.startsWith(own)) return '';
  const number = `${first}${digits.slice(own.length, -8)}0${digits.slice(-8)}`;
  return UNIFORM.test(number) ? number : '';
}

/** The first four digits of the 13-digit number are the tax office. */
export const taxOfficeNumber = (answers: Answers): string => {
  const number = textOf(answers, 'tax_number');
  return UNIFORM.test(number)
    ? number.slice(0, 4)
    : textOf(answers, 'tax_office_number');
};
