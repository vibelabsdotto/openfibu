import { findLegalForm, LEGAL_FORMS } from './catalogue';
import { letterhead, type LetterheadProfile } from './letterhead';

const profile = (over: Partial<LetterheadProfile> = {}): LetterheadProfile => ({
  in_formation: false,
  in_liquidation: false,
  register_type: null,
  register_court: 'Leipzig',
  register_number: '12345',
  registered_office: 'Leipzig',
  management: [
    { name: 'Erika Muster', role: '', chair: false },
    { name: 'Max Muster', role: '', chair: false },
  ],
  supervisory_board_chair: '',
  extras: {},
  ...over,
});
const company = (name: string) => ({
  name,
  registered_office: '',
  commercial_register: '',
  managing_director: '',
});
const form = (key: string) => findLegalForm(key)!;

describe('letterhead', () => {
  it('names seat, register and every managing director of a GmbH', () => {
    expect(
      letterhead(form('gmbh'), profile(), company('Muster GmbH'), []),
    ).toMatchObject({
      lines: [
        'Sitz: Leipzig',
        'Handelsregister: Amtsgericht Leipzig, HRB 12345',
        'Geschäftsführer: Erika Muster, Max Muster',
      ],
      missing: [],
    });
  });

  it('asks for the chair of the board and of the supervisory board', () => {
    const result = letterhead(form('ag'), profile(), company('Muster AG'), []);
    expect(result.missing.map((m) => m.field)).toEqual([
      'management_chair',
      'supervisory_board_chair',
    ]);
  });

  it('names winding up and its organ, and no register before the entry', () => {
    expect(
      letterhead(
        form('ag'),
        profile({ in_liquidation: true }),
        company('Muster AG'),
        [],
      ).lines,
    ).toEqual(
      expect.arrayContaining([
        'in Abwicklung',
        'Abwickler: Erika Muster, Max Muster',
      ]),
    );
    const formation = letterhead(
      form('gmbh'),
      profile({ in_formation: true, register_number: '' }),
      company('Muster GmbH i. G.'),
      [],
    );
    expect(formation.lines[0]).toBe('in Gründung');
    expect(formation.missing).toEqual([]);
  });

  it('adds the general partner of a GmbH & Co. KG with its own details', () => {
    const kg = LEGAL_FORMS.find((f) => f.suffix === 'GmbH & Co. KG')!;
    const partner = {
      role: 'general_partner',
      natural_person: false,
      name: 'Muster Verwaltungs GmbH',
      registered_office: 'Leipzig',
      commercial_register: 'Amtsgericht Leipzig HRB 1',
      managing_director: 'Erika Muster',
    };
    expect(
      letterhead(kg, profile(), company('Muster GmbH & Co. KG'), [partner]),
    ).toMatchObject({
      lines: expect.arrayContaining([
        'Persönlich haftende Gesellschafterin: Muster Verwaltungs GmbH, Sitz Leipzig, Amtsgericht Leipzig HRB 1, vertreten durch Erika Muster',
      ]) as string[],
      missing: [],
    });
    expect(
      letterhead(kg, profile(), company('Muster GmbH & Co. KG'), [
        { ...partner, managing_director: '' },
      ]).missing[0].message,
    ).toContain('Geschäftsführung');
  });

  it('names the owner behind a trade name and the missing addition', () => {
    const owner = {
      ...company('Erika Muster'),
      role: 'owner',
      natural_person: true,
    };
    expect(
      letterhead(form('sole_trader'), profile(), company('Café Mitte'), [owner])
        .lines,
    ).toEqual(['Inhaber: Erika Muster']);
    expect(
      letterhead(form('sole_trader'), profile(), company('Erika Muster'), [
        owner,
      ]).lines,
    ).toEqual([]);
    // The setup stores no owner, it asks for the full name in the company name.
    expect(
      letterhead(form('sole_trader'), profile(), company('Erika Muster'), []),
    ).toMatchObject({ lines: [], missing: [] });
    expect(
      letterhead(form('ug'), profile(), company('Muster UG'), []).missing,
    ).toEqual([
      {
        field: 'legal_form',
        message: 'Im Firmennamen fehlt „UG (haftungsbeschränkt)“.',
      },
    ]);
  });
});
