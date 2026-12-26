import type { AnnualClosing } from '../annual-accounts/closing';
import {
  hasOwners,
  hasPartners,
  hasShares,
  isAdopted,
  isDirect,
  underCommercialLaw,
  type ClosingTraits,
} from '../annual-accounts/traits';
import type { CapitalEntry } from '../annual-accounts/xbrl/report';
import { day, money } from './annual-pdf-format';

/** Who adopts the accounts and in which words, by the properties of the form. */

export interface ResolutionText {
  /** Empty where the law keeps a list of its own (§ 129 AktG). */
  participants: string[];
  opening: string;
  adoption: string;
  distribution: string;
  note: string | null;
  signers: string[];
  /** The recorded day of the adoption is the day of this meeting. */
  dated: boolean;
}

/** Capital accounts of the owners; empty for forms without them. */
export function capitalNames(
  c: AnnualClosing,
): Array<{ name: string; entries: CapitalEntry[] }> {
  const report = c.ebilanz_form?.annual;
  if (!report || !c.traits || !isDirect(c.traits)) return [];
  const numbers = [...new Set(report.capital.map((x) => x.owner))];
  return numbers.map((number) => {
    const owner = report.owners.find((o) => o.number === number);
    return {
      name: [owner?.first_name, owner?.name].filter(Boolean).join(' '),
      entries: report.capital.filter((x) => x.owner === number),
    };
  });
}

export function resolutionText(
  c: AnnualClosing,
  traits: ClosingTraits,
  /** null: it is still to come. */
  adoptedOn: string | null,
): ResolutionText {
  const accounts = `Der Jahresabschluss zum ${day(c.period.to)}`;
  const adopted = `${accounts} wird festgestellt.`;
  const winding = !!c.links?.liquidation;
  const members = c.company.shareholder_label;
  const distribution = `Ausschüttung an die ${members}`;
  const single = c.partners.length === 1;

  if (hasPartners(traits))
    return {
      participants: c.partners.map((p) =>
        // Without fixed contributions there is no share in the capital.
        p.share_percent
          ? `${p.name} (${p.share_percent.replace('.', ',')} %)`
          : p.name,
      ),
      opening: `Die ${members} fassen folgende Beschlüsse:`,
      adoption: underCommercialLaw(traits)
        ? `${accounts} wird festgestellt (§ 121 HGB).`
        : adopted,
      distribution,
      note: null,
      signers: c.partners.map((p) => p.name),
      dated: true,
    };
  if (hasShares(traits) && traits.reserve !== 'aktg')
    return {
      participants: c.partners.map(
        (p) =>
          `${p.name}, Geschäftsanteile ${money(p.contribution)} € (${p.share_percent.replace('.', ',')} %)`,
      ),
      opening: single
        ? 'Der alleinige Gesellschafter fasst folgende Beschlüsse:'
        : 'Die Gesellschafter fassen folgende Beschlüsse:',
      adoption: adopted,
      distribution: 'Ausschüttung an die Gesellschafter',
      note: single
        ? 'Bei nur einem Gesellschafter wird die Niederschrift unverzüglich nach dem Beschluss angefertigt und unterschrieben (§ 48 Abs. 3 GmbHG).'
        : null,
      signers: c.partners.map((p) => `${p.name}, Gesellschafter`),
      dated: true,
    };
  if (hasShares(traits)) {
    const minutes =
      'Werden die Aktien nicht an der Börse gehandelt, reicht hier die Unterschrift des Vorsitzes im Aufsichtsrat statt eines Notars (§ 130 Abs. 1 Satz 3 AktG).';
    const opening = 'Die Hauptversammlung fasst folgende Beschlüsse:';
    if (traits.capital === 'share_capital_with_partners')
      return {
        participants: [],
        opening,
        adoption: `${accounts} wird mit Zustimmung der persönlich haftenden Gesellschafter festgestellt (§ 286 Abs. 1 AktG).`,
        distribution: 'Ausschüttung an die Kommanditaktionäre',
        note: minutes,
        signers: ['Vorsitz im Aufsichtsrat', ...c.company.managers],
        dated: true,
      };
    if (winding)
      return {
        participants: [],
        opening,
        adoption: `${accounts} wird festgestellt (§ 270 Abs. 2 AktG).`,
        distribution,
        note: minutes,
        signers: ['Vorsitz im Aufsichtsrat'],
        dated: true,
      };
    return {
      participants: [],
      opening:
        'Der Aufsichtsrat stellt den Abschluss fest, die Hauptversammlung beschließt über den Bilanzgewinn.',
      adoption: adoptedOn
        ? `Der Aufsichtsrat hat den vom Vorstand aufgestellten Jahresabschluss zum ${day(c.period.to)} am ${day(adoptedOn)} gebilligt. Er ist damit festgestellt (§ 172 AktG).`
        : `Der Aufsichtsrat billigt den vom Vorstand aufgestellten Jahresabschluss zum ${day(c.period.to)}. Mit der Billigung ist er festgestellt (§ 172 AktG).`,
      distribution,
      note: `Über die Verwendung des Bilanzgewinns beschließt die Hauptversammlung (§ 174 AktG). ${minutes}`,
      signers: ['Vorsitz im Aufsichtsrat'],
      dated: false,
    };
  }
  const assembly = c.company.assembly ?? 'Versammlung';
  const cooperative = hasOwners(traits);
  return {
    participants: [],
    opening: `Die ${assembly} fasst folgende Beschlüsse:`,
    adoption: cooperative
      ? `${accounts} wird festgestellt (§ 48 Abs. 1 GenG).`
      : adopted,
    distribution,
    note: null,
    // § 47 Abs. 2 GenG; for an association the articles decide, § 58 Nr. 4 BGB.
    signers: cooperative
      ? ['Vorsitz der Versammlung', `${c.company.managers[0] ?? ''}, Vorstand`]
      : ['Leitung der Versammlung', 'Protokoll'],
    dated: true,
  };
}

/** What the form for signature and resolution asks for this legal form. */
export function resolutionFields(c: AnnualClosing) {
  const traits = c.traits!;
  const shares = hasShares(traits);
  const board =
    traits.reserve === 'aktg' &&
    traits.capital !== 'share_capital_with_partners' &&
    !c.links?.liquidation;
  return {
    prepared_hint:
      hasPartners(traits) && underCommercialLaw(traits)
        ? 'Alle persönlich haftenden Gesellschafter unterschreiben (§ 245 HGB).'
        : shares && traits.reserve !== 'aktg' && !traits.in_liquidation
          ? 'Tag, an dem die Geschäftsführung unterschreibt.'
          : null,
    adopted: !isAdopted(traits, c.company.assembly)
      ? null
      : board
        ? 'Vom Aufsichtsrat gebilligt am'
        : shares && traits.reserve === 'aktg'
          ? 'Beschluss der Hauptversammlung am'
          : shares || hasPartners(traits)
            ? 'Beschluss der Gesellschafter am'
            : 'Beschluss am',
    adopted_hint: traits.publication
      ? 'Kann später kommen. Ohne den Beschluss geht nur die Hinterlegung noch nicht.'
      : 'Kann später kommen.',
    distribution: hasOwners(traits) && !traits.charitable,
    other_reserves: !isDirect(traits),
    legal_reserve: traits.reserve !== 'none',
  };
}
