import { TAX_NUMBER_RE } from '../invoices/pdf-invoice-policy';
import { elsterTaxNumber } from './tax-number';

describe('tax number for ELSTER', () => {
  // Synthetic numbers in the printed form of each state.
  it.each([
    ['93815/08152', 'BW', '2893081508152'],
    ['181/815/08155', 'BY', '9181081508155'],
    ['21/815/08150', 'BE', '1121081508150'],
    ['048/815/08155', 'BB', '3048081508155'],
    ['013 815 08153', 'HE', '2613081508153'],
    ['133/8150/8159', 'NW', '5133081508159'],
    ['201/123/12340', 'SN', '3201012312340'],
    ['151/815/08156', 'TH', '4151081508156'],
    ['2893081508152', null, '2893081508152'],
    ['93/815/08152', 'NW', ''],
    ['93/815/08152', null, ''],
  ])('%s in %s', (printed, state, expected) => {
    expect(printed).toMatch(TAX_NUMBER_RE);
    expect(elsterTaxNumber(printed, state)).toBe(expected);
  });
});
