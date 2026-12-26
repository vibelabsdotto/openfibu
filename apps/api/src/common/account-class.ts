/**
 * SKR04-Kontoklassen (P0-07/P1-09): Kontonummer → Art + Auswertungsgruppe.
 *
 * Recherche-Grundlage (offizieller DATEV SKR04, Abschlussgliederungsprinzip):
 * - collmex.de/skr04.pdf (Fassung 2026), schlecht-partner.de SKR04-PDF (2020),
 *   fuer-gruender.de SKR04-PDF (aktuell) — Kontenklassen 0–9.
 * - ecovis-rts.de/servicecenter/kontenrahmen/skr-04-klasse-{1,2,7}.html.
 *
 * Klassen (erste Ziffer): 0 Anlagevermögen · 1 Umlaufvermögen · 2 Eigenkapital
 * · 3 Fremdkapital · 4 Betriebliche Erträge · 5/6 Betriebliche Aufwendungen
 * · 7 Weitere Erträge und Aufwendungen · 8 frei/Abschluss · 9 Vortrags-,
 * Korrektur- und statistische Konten.
 *
 * SKR04-Korrektur ggü. SKR03-Denke (P1-09): 1000–1099 sind Vorräte, NICHT
 * liquid. Geldmittel: Kasse 1600–1629, Postbank 1700–1730, LZB/Bundesbank
 * 1780–1790, Bank 1800–1850/1855, Finanzmittelanlagen 1890. 1895 ist
 * Verbindlichkeit (passiva). Debitoren: Forderungen 1200–1299 sowie das
 * DATEV-Sachkonto 10000. Eigenkapital: 2900 Gezeichnetes Kapital, 2920
 * Kapitalrücklage, 2930 Gesetzliche Rücklage (§ 5a Abs. 3 GmbHG), 2970
 * Gewinnvortrag / 2978 Verlustvortrag vor Verwendung; Ergebnisverwendung
 * liegt in Klasse 7 (7700–7789).
 */

export type AccountKind =
  'aktiva' | 'passiva' | 'ertrag' | 'aufwand' | 'neutral';

export type AccountGruppe =
  | 'anlagevermoegen'
  | 'vorraete'
  | 'geldmittel'
  | 'forderungen-steuern'
  | 'eigenkapital'
  | 'privat'
  | 'fremdkapital'
  | 'erloese'
  | 'materialaufwand'
  | 'betriebsaufwand'
  | 'finanz-ertraege'
  | 'finanz-aufwand'
  | 'steuern'
  | 'ergebnisverwendung'
  | 'abschluss'
  | 'statistisch'
  | 'unbekannt';

export interface AccountClass {
  kind: AccountKind;
  gruppe: AccountGruppe;
  /** Erste Ziffer (Kontenklasse) bei numerischen Konten, sonst undefined. */
  klasse?: number;
}

const re = /^(\d{1,5})$/;

/** Klassifikation nach Kontonummer (string, führende Nullen optional). */
export function classifyAccount(
  number: string | null | undefined,
  withPartners = false,
): AccountClass {
  if (!number || !re.test(number)) {
    return { kind: 'neutral', gruppe: 'unbekannt' };
  }
  const n = Number(number);
  const klasse = Math.trunc(n / 1000);
  // Bereiche unterhalb der Kontenklasse (z. B. 2100 privat vs. 2900 EK).
  const within = n % 1000;

  // Overrides vor den Klassenregeln:
  // Four-digit SKR04 with five-digit personal accounts, DATEV standard.
  if (n >= 10000 && n <= 69999)
    return { kind: 'aktiva', gruppe: 'forderungen-steuern', klasse: 9 };
  if (n >= 70000 && n <= 99999)
    return { kind: 'passiva', gruppe: 'fremdkapital', klasse: 9 };
  // 1000–1099: In SKR04 Vorräte (RHB, unfertige Erzeugnisse) — nicht liquid.
  if (n >= 1000 && n <= 1099) {
    return { kind: 'aktiva', gruppe: 'vorraete', klasse: 1 };
  }
  // 1600–1629 Kassenbestand ist Geldmittel (1600 Kasse, 1610/1620 Nebenkassen).
  if (n >= 1600 && n <= 1629) {
    return { kind: 'aktiva', gruppe: 'geldmittel', klasse: 1 };
  }

  switch (klasse) {
    case 0:
      return { kind: 'aktiva', gruppe: 'anlagevermoegen', klasse };
    case 1:
      // Rest von Klasse 1: Vorräte, Forderungen, Wertpapiere, Steuern —
      // alles aktiva; Bank 1700–1890 läuft unten als Geldmittel.
      if (n >= 1700 && n <= 1899) {
        // 1895/1896 Verbindlichkeiten ggü. Kreditinstituten → passiva.
        if (n >= 1895 && n <= 1899) {
          return { kind: 'passiva', gruppe: 'fremdkapital', klasse };
        }
        return { kind: 'aktiva', gruppe: 'geldmittel', klasse };
      }
      return {
        kind: 'aktiva',
        gruppe: n <= 1199 ? 'vorraete' : 'forderungen-steuern',
        klasse,
      };
    case 2:
      // Gesellschafterdarlehen der Vollhafter (2020–2029) und Teilhafter
      // (2070–2079) sowie die Privatkonten der Teilhafter (2500–2799) weist
      // der SKR04 2026 als Fremdkapital aus. Ohne Unternehmensform bleiben sie
      // wie bisher Eigenkapital.
      if (
        withPartners &&
        ((within >= 20 && within <= 29) ||
          (within >= 70 && within <= 79) ||
          (within >= 500 && within <= 799))
      ) {
        return { kind: 'passiva', gruppe: 'fremdkapital', klasse };
      }
      // 2100–2199 Privatkonten (SKR03-Relikt im Privat-Kontenblock), Rest EK.
      if (within >= 100 && within <= 199) {
        return { kind: 'passiva', gruppe: 'privat', klasse };
      }
      return { kind: 'passiva', gruppe: 'eigenkapital', klasse };
    case 3:
      return { kind: 'passiva', gruppe: 'fremdkapital', klasse };
    case 4:
      return { kind: 'ertrag', gruppe: 'erloese', klasse };
    case 5:
      return { kind: 'aufwand', gruppe: 'materialaufwand', klasse };
    case 6:
      return { kind: 'aufwand', gruppe: 'betriebsaufwand', klasse };
    case 7:
      // 7000–7299 Erträge (Beteiligungen, Zinsen), 7300–7599 Zins-/Finanz-
      // aufwand, 7600–7699 Steuern, 7700–7899 Ergebnisverwendung (Passiva-
      // gegenkonten zu EK, keine GuV-Salden).
      if (n <= 7299)
        return { kind: 'ertrag', gruppe: 'finanz-ertraege', klasse };
      if (n <= 7599)
        return { kind: 'aufwand', gruppe: 'finanz-aufwand', klasse };
      if (n <= 7699) return { kind: 'aufwand', gruppe: 'steuern', klasse };
      if (n <= 7899)
        return { kind: 'passiva', gruppe: 'ergebnisverwendung', klasse };
      return { kind: 'neutral', gruppe: 'unbekannt', klasse };
    case 8:
      return { kind: 'neutral', gruppe: 'abschluss', klasse };
    case 9:
      return { kind: 'neutral', gruppe: 'statistisch', klasse };
    default:
      // 5-stellige Nummern abseits des 10000-Overrides: unbekannt.
      return { kind: 'neutral', gruppe: 'unbekannt', klasse };
  }
}

/** Bestands-/GuV-Entscheidung: nur ertrag/aufwand sind Erfolgskonten. */
export function isPnlAccount(number: string | null | undefined): boolean {
  const kind = classifyAccount(number).kind;
  return kind === 'ertrag' || kind === 'aufwand';
}

/** Geldtransit und Verrechnungskonto: money on its way, SKR04. */
export const TRANSIT_ACCOUNTS: readonly string[] = ['1360', '1460'];

/** Geldmittel (Bank/Kasse/Paypal) — Basis für Cashflow-Dashboard-Split. */
export function isLiquidAccount(number: string | null | undefined): boolean {
  return classifyAccount(number).gruppe === 'geldmittel';
}

/**
 * Betragsbasis je Posting-Art (P0-07): `import`/`receivable` stehen brutto
 * in `amount` (Steuer enthalten, vgl. src/common/tax.ts BMG-Regel),
 * `manual`/`settlement`/`payment` netto. Vorzeichen wird 1:1 durchgereicht.
 */
export function netAmountForPosting(
  amount: number,
  taxAmount: number,
  postingKind: string | null | undefined,
): number {
  if (postingKind === 'import' || postingKind === 'receivable') {
    return amount - taxAmount;
  }
  return amount;
}
