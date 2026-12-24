import { deDate } from '../common/report-output';
import type { DonationIssuer } from '../legal-forms/types';
import { formatDe } from '../money';

/**
 * Wording of the binding samples for Zuwendungsbestätigungen (§ 50 Abs. 1
 * EStDV), taken word for word from BMF, 07.11.2013, IV C 4 - S 2223/07/0018
 * :005, BStBl I S. 1333, Anlagen 1 to 6, 9 to 15, 17 and 18; still in force per
 * EStH 2025, Anhang 37 I. The letter allows leaving out statements that do not
 * apply; wording and order must stay. Only samples listed here are offered.
 */
export const RECEIPT_SOURCE =
  'BMF-Schreiben vom 7. November 2013, IV C 4 - S 2223/07/0018 :005, BStBl I S. 1333';

export type ReceiptKind = 'money' | 'goods' | 'waiver';
/** Who receives the donation: `donation_issuer` of the legal form. */
export type ReceiptIssuer = DonationIssuer;

const SAMPLES: Record<
  ReceiptIssuer,
  {
    label: string;
    issuer: string;
    subject: string;
    money: { sample: number; title: string };
    goods: { sample: number; title: string };
    collective: { sample: number; title: string };
  }
> = {
  body: {
    label: 'Verein oder andere gemeinnützige Körperschaft',
    issuer:
      'Aussteller (Bezeichnung und Anschrift der steuerbegünstigten Einrichtung)',
    subject:
      'im Sinne des § 10b des Einkommensteuergesetzes an eine der in § 5 Abs. 1 Nr. 9 des Körperschaftsteuergesetzes bezeichneten Körperschaften, Personenvereinigungen oder Vermögensmassen',
    money: {
      sample: 3,
      title: 'Bestätigung über Geldzuwendungen/Mitgliedsbeitrag',
    },
    goods: { sample: 4, title: 'Bestätigung über Sachzuwendungen' },
    collective: {
      sample: 14,
      title: 'Sammelbestätigung über Geldzuwendungen/Mitgliedsbeiträge',
    },
  },
  foundation: {
    label: 'Stiftung des privaten Rechts',
    issuer:
      'Aussteller (Bezeichnung und Anschrift der inländischen Stiftung des privaten Rechts)',
    subject:
      'im Sinne des § 10b des Einkommensteuergesetzes an inländische Stiftungen des privaten Rechts',
    money: { sample: 11, title: 'Bestätigung über Geldzuwendungen' },
    goods: { sample: 12, title: 'Bestätigung über Sachzuwendungen' },
    collective: { sample: 18, title: 'Sammelbestätigung über Geldzuwendungen' },
  },
  public: {
    label: 'Juristische Person des öffentlichen Rechts',
    issuer:
      'Aussteller (Bezeichnung und Anschrift der inländischen juristischen Person des öffentlichen Rechts oder der inländischen öffentlichen Dienststelle)',
    subject:
      'im Sinne des § 10b des Einkommensteuergesetzes an inländische juristische Personen des öffentlichen Rechts oder inländische öffentliche Dienststellen',
    money: { sample: 1, title: 'Bestätigung über Geldzuwendungen' },
    goods: { sample: 2, title: 'Bestätigung über Sachzuwendungen' },
    collective: { sample: 13, title: 'Sammelbestätigung über Geldzuwendungen' },
  },
  public_foundation: {
    label: 'Stiftung des öffentlichen Rechts',
    issuer:
      'Aussteller (Bezeichnung und Anschrift der inländischen Stiftung des öffentlichen Rechts)',
    subject:
      'im Sinne des § 10b des Einkommensteuergesetzes an inländische Stiftungen des öffentlichen Rechts',
    money: { sample: 9, title: 'Bestätigung über Geldzuwendungen' },
    goods: { sample: 10, title: 'Bestätigung über Sachzuwendungen' },
    collective: { sample: 17, title: 'Sammelbestätigung über Geldzuwendungen' },
  },
  party: {
    label: 'Politische Partei',
    issuer: 'Bezeichnung und Anschrift der Partei',
    subject:
      'im Sinne des § 34g, § 10b des Einkommensteuergesetzes an politische Parteien im Sinne des Parteiengesetzes',
    money: {
      sample: 5,
      title: 'Bestätigung über Geldzuwendungen/Mitgliedsbeitrag',
    },
    goods: { sample: 6, title: 'Bestätigung über Sachzuwendungen' },
    collective: {
      sample: 15,
      title: 'Sammelbestätigung über Geldzuwendungen/Mitgliedsbeiträge',
    },
  },
};

export const LIABILITY_NOTE =
  'Wer vorsätzlich oder grob fahrlässig eine unrichtige Zuwendungsbestätigung erstellt oder veranlasst, dass Zuwendungen nicht zu den in der Zuwendungsbestätigung angegebenen steuerbegünstigten Zwecken verwendet werden, haftet für die entgangene Steuer (§ 10b Abs. 4 EStG, § 9 Abs. 3 KStG, § 9 Nr. 5 GewStG).';
export const PARTY_LIABILITY_NOTE =
  'Wer vorsätzlich oder grob fahrlässig eine unrichtige Zuwendungsbestätigung erstellt oder veranlasst, dass Zuwendungen nicht zu den in der Zuwendungsbestätigung angegebenen steuerbegünstigten Zwecken verwendet werden, haftet für die entgangene Steuer (§ 34g Satz 3, § 10b Abs. 4 EStG).';
export const NOTICE_NOTE =
  'Diese Bestätigung wird nicht als Nachweis für die steuerliche Berücksichtigung der Zuwendung anerkannt, wenn das Datum des Freistellungsbescheides länger als 5 Jahre bzw. das Datum der Feststellung der Einhaltung der satzungsmäßigen Voraussetzungen nach § 60a Abs. 1 AO länger als 3 Jahre seit Ausstellung des Bescheides zurückliegt (§ 63 Abs. 5 AO).';
export const FORWARDING_NOTE =
  'Nur in den Fällen der Weiterleitung an steuerbegünstigte Körperschaften im Sinne von § 5 Abs. 1 Nr. 9 KStG:';

const GOODS_ORIGIN = {
  business:
    'Die Sachzuwendung stammt nach den Angaben des Zuwendenden aus dem Betriebsvermögen. Die Zuwendung wurde nach dem Wert der Entnahme (ggf. mit dem niedrigeren gemeinen Wert) und nach der Umsatzsteuer, die auf die Entnahme entfällt, bewertet.',
  private:
    'Die Sachzuwendung stammt nach den Angaben des Zuwendenden aus dem Privatvermögen.',
  unknown:
    'Der Zuwendende hat trotz Aufforderung keine Angaben zur Herkunft der Sachzuwendung gemacht.',
} as const;

export interface ReceiptItem {
  date: string;
  /** Minor units. */
  amount: number;
  fee: boolean;
  waiver: boolean;
  endowment: boolean;
  /** Confirmed booking; not printed. */
  booking_id?: string;
}
/** Everything the printed receipt needs; frozen when it is issued. */
export interface ReceiptContent {
  issuer_type: ReceiptIssuer;
  kind: ReceiptKind;
  collective: boolean;
  issuer: { name: string; street: string; zip: string; city: string };
  donor: { name: string; address: string };
  amount: number;
  amount_words: string;
  period_from: string | null;
  period_to: string | null;
  items: ReceiptItem[];
  purpose: string;
  notice: {
    kind: 'exemption' | 'determination';
    date: string;
    tax_office: string;
    tax_number: string;
    assessment_period: string;
    purposes: string;
  } | null;
  no_excluded_fee: boolean;
  not_consumable: boolean;
  goods: {
    description: string;
    origin: keyof typeof GOODS_ORIGIN;
    documents: boolean;
  } | null;
  /** Kept with the copy, not printed (§ 50 Abs. 7 EStDV, § 10b Abs. 3 EStG). */
  records: { value_basis: string; waiver_basis: string };
  place: string;
  issued_on: string | null;
}

export type ReceiptBlock =
  | { type: 'field'; label: string; value: string }
  | { type: 'fields'; fields: { label: string; value: string }[] }
  | { type: 'text'; text: string }
  | { type: 'check'; text: string }
  | { type: 'yes_no'; text: string; yes: boolean };

/** The sample as a list of blocks, in the order of the official form. */
export function receiptLayout(c: ReceiptContent): {
  sample: number;
  issuer_label: string;
  title: string;
  subject: string;
  blocks: ReceiptBlock[];
  signature: string;
  notes: string[];
  annex: { columns: string[]; rows: string[][]; total: string } | null;
} {
  const s = SAMPLES[c.issuer_type];
  const party = c.issuer_type === 'party';
  const publicLaw =
    c.issuer_type === 'public' || c.issuer_type === 'public_foundation';
  const foundation =
    c.issuer_type === 'foundation' || c.issuer_type === 'public_foundation';
  const withFees = c.issuer_type === 'body' || party;
  const sample = c.collective
    ? s.collective
    : c.kind === 'goods'
      ? s.goods
      : s.money;
  const blocks: ReceiptBlock[] = [];
  const euro = `${formatDe(c.amount)} €`;
  blocks.push(
    {
      type: 'field',
      label: 'Name und Anschrift des Zuwendenden:',
      value: [c.donor.name, c.donor.address].filter(Boolean).join('\n'),
    },
    {
      type: 'fields',
      fields: [
        {
          label: c.collective
            ? 'Gesamtbetrag der Zuwendung - in Ziffern -'
            : `${c.kind === 'goods' ? 'Wert' : 'Betrag'} der Zuwendung - in Ziffern -`,
          value: euro,
        },
        { label: '- in Buchstaben -', value: c.amount_words },
        c.collective
          ? {
              label: 'Zeitraum der Sammelbestätigung:',
              value: `${deDate(c.period_from ?? '')} - ${deDate(c.period_to ?? '')}`,
            }
          : { label: 'Tag der Zuwendung:', value: deDate(c.items[0].date) },
      ],
    },
  );
  const purpose: ReceiptBlock = {
    type: 'text',
    text: party
      ? 'Es wird bestätigt, dass diese Zuwendung ausschließlich für die satzungsgemäßen Zwecke verwendet wird.'
      : `Es wird bestätigt, dass die Zuwendung nur zur Förderung ${c.purpose} verwendet wird.`,
  };
  const waiver: ReceiptBlock = {
    type: 'yes_no',
    text: `Es handelt sich um den Verzicht auf ${party ? 'die ' : ''}Erstattung von Aufwendungen`,
    yes: c.items[0].waiver,
  };
  const goods: ReceiptBlock[] = c.goods
    ? [
        {
          type: 'field',
          label:
            'Genaue Bezeichnung der Sachzuwendung mit Alter, Zustand, Kaufpreis usw.',
          value: c.goods.description,
        },
        { type: 'check', text: GOODS_ORIGIN[c.goods.origin] },
        ...(c.goods.documents
          ? [
              {
                type: 'check' as const,
                text: 'Geeignete Unterlagen, die zur Wertermittlung gedient haben, z. B. Rechnung, Gutachten, liegen vor.',
              },
            ]
          : []),
      ]
    : [];
  const n = c.notice;
  const notice: ReceiptBlock[] = n
    ? [
        {
          type: 'check',
          text:
            n.kind === 'exemption'
              ? `Wir sind wegen Förderung ${n.purposes} nach dem Freistellungsbescheid bzw. nach der Anlage zum Körperschaftsteuerbescheid des Finanzamtes ${n.tax_office}, StNr. ${n.tax_number}, vom ${deDate(n.date)} für den letzten Veranlagungszeitraum ${n.assessment_period} nach § 5 Abs. 1 Nr. 9 des Körperschaftsteuergesetzes von der Körperschaftsteuer und nach § 3 Nr. 6 des Gewerbesteuergesetzes von der Gewerbesteuer befreit.`
              : `Die Einhaltung der satzungsmäßigen Voraussetzungen nach den §§ 51, 59, 60 und 61 AO wurde vom Finanzamt ${n.tax_office}, StNr. ${n.tax_number}, mit Bescheid vom ${deDate(n.date)} nach § 60a AO gesondert festgestellt. Wir fördern nach unserer Satzung ${n.purposes}.`,
        },
      ]
    : [];
  const stock: ReceiptBlock[] = foundation
    ? [
        ...(!c.collective && c.items[0].endowment
          ? [
              {
                type: 'check' as const,
                text: 'Die Zuwendung erfolgte in das zu erhaltende Vermögen (Vermögensstock).',
              },
            ]
          : []),
        ...(c.not_consumable
          ? [
              {
                type: 'check' as const,
                text: 'Es handelt sich nicht um Zuwendungen in das verbrauchbare Vermögen einer Stiftung.',
              },
            ]
          : []),
      ]
    : [];
  if (publicLaw) {
    if (c.kind === 'goods') blocks.push(...goods);
    blocks.push(purpose);
    if (!c.collective && c.kind !== 'goods') blocks.push(waiver);
    blocks.push(
      ...stock,
      { type: 'text', text: 'Die Zuwendung wird' },
      {
        type: 'check',
        text: 'von uns unmittelbar für den angegebenen Zweck verwendet.',
      },
    );
  } else {
    if (c.kind === 'goods') blocks.push(...goods);
    else if (!c.collective) blocks.push(waiver);
    blocks.push(...notice, purpose);
    if (c.issuer_type === 'body' && c.kind !== 'goods' && c.no_excluded_fee)
      blocks.push(
        {
          type: 'text',
          text: 'Nur für steuerbegünstigte Einrichtungen, bei denen die Mitgliedsbeiträge steuerlich nicht abziehbar sind:',
        },
        {
          type: 'check',
          text: 'Es wird bestätigt, dass es sich nicht um einen Mitgliedsbeitrag handelt, dessen Abzug nach § 10b Abs. 1 des Einkommensteuergesetzes ausgeschlossen ist.',
        },
      );
    blocks.push(...stock);
  }
  if (c.collective) {
    blocks.push(
      {
        type: 'text',
        text: 'Es wird bestätigt, dass über die in der Gesamtsumme enthaltenen Zuwendungen keine weiteren Bestätigungen, weder formelle Zuwendungsbestätigungen noch Beitragsquittungen oder Ähnliches ausgestellt wurden und werden.',
      },
      {
        type: 'text',
        text: 'Ob es sich um den Verzicht auf Erstattung von Aufwendungen handelt, ist der Anlage zur Sammelbestätigung zu entnehmen.',
      },
    );
    if (foundation)
      blocks.push({
        type: 'text',
        text: 'Ob die Zuwendung in das zu erhaltende Vermögen (Vermögensstock) erfolgt ist, ist der Anlage zur Sammelbestätigung zu entnehmen.',
      });
  }
  // Samples 9 and 10 read „in Fällen“, 1, 2, 13 and 17 „in den Fällen“.
  const forwarding =
    c.issuer_type === 'public_foundation' && !c.collective
      ? FORWARDING_NOTE.replace('in den Fällen', 'in Fällen')
      : FORWARDING_NOTE;
  const yesNo = (v: boolean) => (v ? 'ja' : 'nein');
  const waiverColumn = 'Verzicht auf die Erstattung von Aufwendungen (ja/nein)';
  return {
    sample: sample.sample,
    issuer_label: s.issuer,
    title: sample.title,
    subject: s.subject,
    blocks,
    signature: party
      ? '(Ort, Datum, Unterschrift(en) und Funktion(en))'
      : '(Ort, Datum und Unterschrift des Zuwendungsempfängers)',
    notes: [
      party ? PARTY_LIABILITY_NOTE : LIABILITY_NOTE,
      ...(publicLaw
        ? [`${forwarding}\n${NOTICE_NOTE}`]
        : party
          ? []
          : [NOTICE_NOTE]),
    ],
    annex: c.collective
      ? {
          columns: [
            'Datum der Zuwendung',
            ...(withFees
              ? ['Art der Zuwendung (Geldzuwendung/Mitgliedsbeitrag)']
              : foundation
                ? [
                    'Zuwendung erfolgte in das zu erhaltende Vermögen (Vermögensstock) (ja/nein)',
                  ]
                : []),
            waiverColumn,
            'Betrag',
          ],
          rows: c.items.map((i) => [
            deDate(i.date),
            ...(withFees
              ? [i.fee ? 'Mitgliedsbeitrag' : 'Geldzuwendung']
              : foundation
                ? [yesNo(i.endowment)]
                : []),
            yesNo(i.waiver),
            `${formatDe(i.amount)} €`,
          ]),
          total: euro,
        }
      : null,
  };
}
export const issuerLabel = (issuer: ReceiptIssuer) => SAMPLES[issuer].label;
