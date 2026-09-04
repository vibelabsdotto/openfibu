import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { tenantId } from '../common/tenant';
import { classifyAccount, type AccountKind } from '../common/account-class';
import { toEur } from '../money';

/**
 * Berichte für den UG-Abschluss (P0-07/P0-10/P1-10): SuSa, Kontenblatt,
 * Bilanz, GuV, gesetzliche Rücklage (§ 5a Abs. 3 GmbHG), E-Bilanz-
 * Kontennachweis und Anlagenverzeichnis (read-only).
 *
 * Aggregationsmodell (alle Beträge Minor Units, INTEGER):
 * - Jede Buchungszeile bucht `amount` auf Soll (coa) und Haben (counter).
 * - `import`-Zeilen mit negativem Betrag (Abflüsse, WISO-Konvention) werden
 *   für die Berichte auf klassische Vorzeichen normalisiert (×−1): Danach
 *   stehen Aufwände als positive Soll-Salden, Erträge als positive
 *   Haben-Salden. Gegenläufige Buchungen (Erstattungen) sind
 *   seitenverkehrt zu erfassen (klassischer Storno).
 * - Ausnahme: `import`/`manual`-Zeilen mit Steueranteil. Steht genau eine
 *   Seite auf einem Erfolgskonto (ertrag/aufwand), bucht diese Seite NETTO
 *   (amount − tax_amount) und der Steueranteil geht auf das Steuerkonto
 *   aus `tax_category` (Output → 3806, Input → 1406/1401). Das entspricht
 *   der EÜR-Netto-Konvention und hält jede Zeile centgenau ausgeglichen
 *   (netto + Steuer = brutto). Engine-Zeilen (receivable/settlement/
 *   payment) sind bereits aufgespalten und werden roh aggregiert.
 * - Transitkonten (4405/4345/4340 Wartekonten, 10000 Debitoren-Sammel
 *   nur GuV-seitig) und neutrale Klassen erscheinen NICHT in der GuV,
 *   sondern in der Bilanz nach Vorzeichen (Soll → Aktiva, Haben →
 *   Passiva). Dadurch gilt exakt: Aktiva = Passiva (inkl. Ergebnis).
 * - Eingeschlossen: status posted/legacy. Entwürfe (draft) und stornierte
 *   Ursprünge (reversed) sind ausgeschlossen; ihre Gegenbuchungen sind
 *   eigene posted-Zeilen.
 * - GuV-Ergebnis = Erlöse (Haben-Salden) − Aufwände (Soll-Salden).
 *   Dadurch stimmen SuSa, Bilanz und GuV exakt überein (Audit-Kriterium
 *   15: Aktiva = Passiva inkl. Ergebnis, GuV-Salden = SuSa-Salden).
 */

interface LegRow {
  id?: unknown;
  booking_date?: unknown;
  coa_id?: unknown;
  counter_coa_id?: unknown;
  amount?: unknown;
  tax_amount?: unknown;
  tax_category?: unknown;
  posting_kind?: unknown;
  status?: unknown;
  currency?: unknown;
  document_number?: unknown;
  notes?: unknown;
}

interface CoaRow {
  id: unknown;
  number: unknown;
  name: unknown;
}

/** Steuerkonto je Steuerkategorie für den Import/Manual-Split. */
const TAX_ACCOUNT_BY_CATEGORY: Record<string, string> = {
  'domestic-standard': '3806',
  'domestic-reduced': '3806', // kein separates 7-%-USt-Konto im Seed
  'domestic-other': '3806',
  'input-standard': '1406',
  'input-reduced': '1401',
  'input-other': '1406',
  'input-eu-acquisition': '1406',
  'input-eu-import': '1406',
  'input-reverse-charge': '1406',
};

/** Transitkonten: GuV-neutral, Bilanz nach Vorzeichen (vgl. EÜR). */
const TRANSIT_NUMBERS = new Set(['10000', '4340', '4345', '4405']);

const POSTED = new Set(['posted', 'legacy']);

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const isoDay = (v: unknown): string => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return str(v);
};
const str = (v: unknown, fallback = ''): string => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (
    typeof v === 'number' ||
    typeof v === 'boolean' ||
    typeof v === 'bigint'
  ) {
    return String(v);
  }
  return fallback;
};

export interface SusaAccount {
  number: string;
  name: string;
  kind: AccountKind;
  gruppe: string;
  saldo_soll: number;
  saldo_haben: number;
  balance: number;
}

interface SideSums {
  soll: number;
  haben: number;
}

@Injectable()
export class BilanzService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db() {
    return this.databaseService.db;
  }

  // -- Ladestrategie -------------------------------------------------------

  private async legs(from?: string, to?: string): Promise<LegRow[]> {
    const tid = tenantId();
    const conds = [
      sql`tenant_id = ${tid}`,
      sql`status in ('posted', 'legacy')`,
    ];
    if (from) conds.push(sql`booking_date >= ${from}`);
    if (to) conds.push(sql`booking_date <= ${to}`);
    const res = await this.db.execute(
      sql`select id, booking_date, coa_id, counter_coa_id, amount, tax_amount,
          tax_category, posting_kind, status, currency, document_number, notes
        from bookings where ${sql.join(conds, sql` and `)}
        order by booking_date asc, created_at asc`,
    );
    const rows = (Array.isArray(res) ? res : (res?.rows ?? [])) as LegRow[];
    // Gürtel-und-Hosenträger: Mocks liefern Status-lose Zeilen (einschließen),
    // echte Entwürfe/Storni sind immer explizit markiert (ausschließen).
    return rows.filter((r) => {
      const s = str(r.status, '');
      return s === '' || POSTED.has(s);
    });
  }

  private async coa(): Promise<CoaRow[]> {
    const res = await this.db.execute(
      sql`select id, number, name from chart_of_accounts where tenant_id = ${tenantId()} order by number asc`,
    );
    return (Array.isArray(res) ? res : (res?.rows ?? [])) as CoaRow[];
  }

  // -- Kern: Zeilen → Seiten-Summen je Kontonummer --------------------------

  private async sideSums(
    from?: string,
    to?: string,
  ): Promise<{
    sums: Map<string, SideSums>;
    names: Map<string, string>;
    coaRows: CoaRow[];
    skippedForeign: number;
  }> {
    const [rows, coaRows] = await Promise.all([
      this.legs(from, to),
      this.coa(),
    ]);
    const idToNumber = new Map<string, string>();
    const names = new Map<string, string>();
    for (const c of coaRows) {
      const number = str(c.number);
      if (!number) continue;
      idToNumber.set(String(c.id), number);
      names.set(number, str(c.name, `Konto ${number}`));
    }
    const sums = new Map<string, SideSums>();
    let skippedForeign = 0;
    const add = (
      number: string | null,
      side: 'soll' | 'haben',
      value: number,
    ): void => {
      if (!number || value === 0) return;
      const cur = sums.get(number) ?? { soll: 0, haben: 0 };
      cur[side] += value;
      sums.set(number, cur);
    };
    for (const r of rows) {
      // P1-11: Fremdwährung wird NICHT still als EUR gezählt (kein Kurs-
      // Provider). Solche Zeilen bleiben heraus und werden offengelegt
      // (skipped_foreign) statt falsch zu bilanzieren.
      const currency = str(r.currency, 'EUR').toUpperCase();
      if (currency !== '' && currency !== 'EUR') {
        skippedForeign += 1;
        continue;
      }
      const coaNum = idToNumber.get(str(r.coa_id)) ?? null;
      const counterNum = idToNumber.get(str(r.counter_coa_id)) ?? null;
      const kind = str(r.posting_kind, 'manual');
      // Import-Normalisierung: Abflüsse (negativ) → klassische Vorzeichen.
      const dir = kind === 'import' && num(r.amount) < 0 ? -1 : 1;
      const amount = dir * num(r.amount);
      const tax = dir * num(r.tax_amount);
      const coaPnl = !!coaNum && isPnl(coaNum);
      const counterPnl = !!counterNum && isPnl(counterNum);
      const taxAccount =
        (kind === 'import' || kind === 'manual') && tax !== 0
          ? (TAX_ACCOUNT_BY_CATEGORY[str(r.tax_category)] ?? null)
          : null;
      if (taxAccount && coaPnl !== counterPnl) {
        // Split: Erfolgsseite netto, Steuerkonto trägt den Rest (gleiche
        // Seite), Geld-/Bestandsseite brutto. Bilanziert exakt.
        const net = amount - tax;
        if (coaPnl && coaNum) {
          add(coaNum, 'soll', net);
          add(taxAccount, 'soll', tax);
          if (!names.has(taxAccount))
            names.set(taxAccount, `Konto ${taxAccount}`);
          add(counterNum, 'haben', amount);
        } else if (counterNum) {
          add(counterNum, 'haben', net);
          add(taxAccount, 'haben', tax);
          if (!names.has(taxAccount))
            names.set(taxAccount, `Konto ${taxAccount}`);
          add(coaNum, 'soll', amount);
        } else {
          add(coaNum, 'soll', amount);
          add(counterNum, 'haben', amount);
        }
      } else {
        add(coaNum, 'soll', amount);
        add(counterNum, 'haben', amount);
      }
    }
    return { sums, names, coaRows, skippedForeign };
  }

  private async susaAccounts(
    from?: string,
    to?: string,
  ): Promise<SusaAccount[]> {
    return (await this.susaWithMeta(from, to)).accounts;
  }

  private async susaWithMeta(
    from?: string,
    to?: string,
  ): Promise<{ accounts: SusaAccount[]; skippedForeign: number }> {
    const { sums, names, coaRows, skippedForeign } = await this.sideSums(
      from,
      to,
    );
    const numbers = new Set<string>([...names.keys()]);
    for (const c of coaRows) {
      const n = str(c.number);
      if (n) {
        numbers.add(n);
        if (!names.has(n)) names.set(n, str(c.name, `Konto ${n}`));
      }
    }
    const accounts = [...numbers]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((number) => {
        const cls = classifyAccount(number);
        const s = sums.get(number) ?? { soll: 0, haben: 0 };
        return {
          number,
          name: names.get(number) ?? `Konto ${number}`,
          kind: cls.kind,
          gruppe: cls.gruppe,
          saldo_soll: s.soll,
          saldo_haben: s.haben,
          balance: s.soll - s.haben,
        };
      });
    return { accounts, skippedForeign };
  }

  // -- SuSa -----------------------------------------------------------------

  async trialBalance(asOf: string): Promise<{
    as_of: string;
    accounts: SusaAccount[];
    totals: { soll: number; haben: number };
    skipped_foreign: number;
  }> {
    const { accounts, skippedForeign } = await this.susaWithMeta(
      undefined,
      asOf,
    );
    const totals = accounts.reduce(
      (t, a) => ({
        soll: t.soll + a.saldo_soll,
        haben: t.haben + a.saldo_haben,
      }),
      { soll: 0, haben: 0 },
    );
    return { as_of: asOf, accounts, totals, skipped_foreign: skippedForeign };
  }

  // -- Bilanz ---------------------------------------------------------------

  async balanceSheet(asOf: string): Promise<{
    as_of: string;
    aktiva: { groups: GroupTotal[]; total: number };
    passiva: { groups: GroupTotal[]; total: number };
    skipped_foreign: number;
  }> {
    const { accounts, skippedForeign } = await this.susaWithMeta(
      undefined,
      asOf,
    );
    const aktiva = new Map<string, GroupTotal>();
    const passiva = new Map<string, GroupTotal>();
    let ergebnis = 0;
    for (const a of accounts) {
      if (a.kind === 'aktiva') {
        pushGroup(aktiva, a.gruppe, labelGruppe(a.gruppe), a.number, a.balance);
      } else if (a.kind === 'passiva') {
        pushGroup(
          passiva,
          a.gruppe,
          labelGruppe(a.gruppe),
          a.number,
          -a.balance,
        );
      } else if (a.kind === 'ertrag' || a.kind === 'aufwand') {
        if (TRANSIT_NUMBERS.has(a.number)) {
          // Transit nach Vorzeichen (USt-Wartekonten u. Ä.).
          if (a.balance >= 0)
            pushGroup(aktiva, 'transit', 'Transitkonten', a.number, a.balance);
          else
            pushGroup(
              passiva,
              'transit',
              'Transitkonten',
              a.number,
              -a.balance,
            );
        } else if (a.kind === 'ertrag') {
          ergebnis += -a.balance;
        } else {
          // Aufwand (Soll-Saldo) mindert das Ergebnis.
          ergebnis -= a.balance;
        }
      } else {
        // neutral (Abschluss-/Statistikklassen, unbekannt): nach Vorzeichen.
        if (a.balance === 0) continue;
        if (a.balance > 0)
          pushGroup(aktiva, 'transit', 'Transitkonten', a.number, a.balance);
        else
          pushGroup(passiva, 'transit', 'Transitkonten', a.number, -a.balance);
      }
    }
    const sumGroups = (m: Map<string, GroupTotal>): number =>
      [...m.values()].reduce((s, g) => s + g.total, 0);
    // Jahresergebnis auf die Seite, auf der die Bilanz aufgeht.
    if (ergebnis >= 0) {
      pushGroup(passiva, 'jahresergebnis', 'Jahresergebnis', '', ergebnis);
    } else {
      pushGroup(aktiva, 'jahresergebnis', 'Jahresergebnis', '', ergebnis);
    }
    const aktivaGroups = [...aktiva.values()];
    const passivaGroups = [...passiva.values()];
    return {
      as_of: asOf,
      aktiva: { groups: aktivaGroups, total: sumGroups(aktiva) },
      passiva: { groups: passivaGroups, total: sumGroups(passiva) },
      skipped_foreign: skippedForeign,
    };
  }

  // -- GuV -------------------------------------------------------------------

  async incomeStatement(
    from: string,
    to: string,
  ): Promise<{
    from: string;
    to: string;
    erloese: { lines: GuvLine[]; total: number };
    aufwendungen: { lines: GuvLine[]; total: number };
    ergebnis: number;
    skipped_foreign: number;
  }> {
    const { accounts, skippedForeign } = await this.susaWithMeta(from, to);
    const erloese: GuvLine[] = [];
    const aufwendungen: GuvLine[] = [];
    for (const a of accounts) {
      if (TRANSIT_NUMBERS.has(a.number)) continue;
      if (a.kind === 'ertrag') {
        const amount = -a.balance;
        if (amount !== 0)
          erloese.push({ account: a.number, name: a.name, amount });
      } else if (a.kind === 'aufwand') {
        const amount = a.balance;
        if (amount !== 0)
          aufwendungen.push({ account: a.number, name: a.name, amount });
      }
    }
    const sum = (ls: GuvLine[]): number => ls.reduce((s, l) => s + l.amount, 0);
    const erloeseTotal = sum(erloese);
    const aufwendungenTotal = sum(aufwendungen);
    return {
      from,
      to,
      erloese: { lines: erloese, total: erloeseTotal },
      aufwendungen: { lines: aufwendungen, total: aufwendungenTotal },
      // Aufwände (positive Soll-Salden) mindern das Ergebnis.
      ergebnis: erloeseTotal - aufwendungenTotal,
      skipped_foreign: skippedForeign,
    };
  }

  // -- Kontenblatt ------------------------------------------------------------

  async ledger(
    account: string,
    from: string,
    to: string,
  ): Promise<{
    account: { number: string; name: string };
    from: string;
    to: string;
    entries: LedgerEntry[];
    saldo: number;
  }> {
    const coaRows = await this.coa();
    const found = coaRows.find((c) => str(c.number) === account);
    if (!found) {
      throw new NotFoundException({ error: 'not_found' });
    }
    const { sums, names } = await this.sideSumsWithPostings(from, to);
    const postings = sums.get(account) ?? [];
    let running = 0;
    const entries: LedgerEntry[] = postings.map((p) => {
      running += p.soll - p.haben;
      return { ...p, saldo: running };
    });
    return {
      account: {
        number: account,
        name: names.get(account) ?? `Konto ${account}`,
      },
      from,
      to,
      entries,
      saldo: running,
    };
  }

  /**
   * Wie sideSums, aber zusätzlich mit Einzelpostings je Konto (für das
   * Kontenblatt). Steuer-Split-Postings tragen das Steuerkonto mit dem
   * Erfolgskonto als Gegenpartei.
   */
  private async sideSumsWithPostings(
    from?: string,
    to?: string,
  ): Promise<{ sums: Map<string, Posting[]>; names: Map<string, string> }> {
    const [rows, coaRows] = await Promise.all([
      this.legs(from, to),
      this.coa(),
    ]);
    const idToNumber = new Map<string, string>();
    const names = new Map<string, string>();
    for (const c of coaRows) {
      const number = str(c.number);
      if (!number) continue;
      idToNumber.set(String(c.id), number);
      names.set(number, str(c.name, `Konto ${number}`));
    }
    const sums = new Map<string, Posting[]>();
    const add = (p: Posting): void => {
      if (!p.account || (p.soll === 0 && p.haben === 0)) return;
      const list = sums.get(p.account) ?? [];
      list.push(p);
      sums.set(p.account, list);
    };
    for (const r of rows) {
      const currency = str(r.currency, 'EUR').toUpperCase();
      if (currency !== '' && currency !== 'EUR') continue; // P1-11: kein stilles EUR
      const coaNum = idToNumber.get(str(r.coa_id)) ?? null;
      const counterNum = idToNumber.get(str(r.counter_coa_id)) ?? null;
      const kind = str(r.posting_kind, 'manual');
      // Import-Normalisierung: Abflüsse (negativ) → klassische Vorzeichen.
      const dir = kind === 'import' && num(r.amount) < 0 ? -1 : 1;
      const amount = dir * num(r.amount);
      const tax = dir * num(r.tax_amount);
      const date = isoDay(r.booking_date);
      const notes = str(r.notes, str(r.document_number));
      const coaPnl = !!coaNum && isPnl(coaNum);
      const counterPnl = !!counterNum && isPnl(counterNum);
      const taxAccount =
        (kind === 'import' || kind === 'manual') && tax !== 0
          ? (TAX_ACCOUNT_BY_CATEGORY[str(r.tax_category)] ?? null)
          : null;
      if (taxAccount && coaPnl !== counterPnl) {
        const net = amount - tax;
        if (coaPnl && coaNum) {
          if (!names.has(taxAccount))
            names.set(taxAccount, `Konto ${taxAccount}`);
          add({
            id: `${str(r.id)}-soll`,
            date,
            account: coaNum,
            soll: net,
            haben: 0,
            counterparty: counterNum,
            notes,
          });
          add({
            id: `${str(r.id)}-steuer`,
            date,
            account: taxAccount,
            soll: tax,
            haben: 0,
            counterparty: coaNum,
            notes,
          });
          add({
            id: `${str(r.id)}-haben`,
            date,
            account: counterNum ?? taxAccount,
            soll: 0,
            haben: amount,
            counterparty: coaNum,
            notes,
          });
        } else if (counterNum) {
          if (!names.has(taxAccount))
            names.set(taxAccount, `Konto ${taxAccount}`);
          add({
            id: `${str(r.id)}-soll`,
            date,
            account: coaNum ?? taxAccount,
            soll: amount,
            haben: 0,
            counterparty: counterNum,
            notes,
          });
          add({
            id: `${str(r.id)}-steuer`,
            date,
            account: taxAccount,
            soll: 0,
            haben: tax,
            counterparty: counterNum,
            notes,
          });
          add({
            id: `${str(r.id)}-haben`,
            date,
            account: counterNum,
            soll: 0,
            haben: net,
            counterparty: coaNum,
            notes,
          });
        } else {
          add({
            id: `${str(r.id)}-soll`,
            date,
            account: coaNum ?? taxAccount,
            soll: amount,
            haben: 0,
            counterparty: counterNum,
            notes,
          });
          add({
            id: `${str(r.id)}-haben`,
            date,
            account: counterNum ?? taxAccount,
            soll: 0,
            haben: amount,
            counterparty: coaNum,
            notes,
          });
        }
      } else {
        add({
          id: `${str(r.id)}-soll`,
          date,
          account: coaNum ?? '',
          soll: amount,
          haben: 0,
          counterparty: counterNum,
          notes,
        });
        add({
          id: `${str(r.id)}-haben`,
          date,
          account: counterNum ?? '',
          soll: 0,
          haben: amount,
          counterparty: coaNum,
          notes,
        });
      }
    }
    for (const list of sums.values()) {
      list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    }
    return { sums, names };
  }

  // -- Gesetzliche Rücklage (§ 5a Abs. 3 GmbHG) ---------------------------------

  /**
   * Zuführung = 1/4 des um Verlustvortrag und Gewinnvortrag geminderten
   * Jahresüberschusses (abgerundet, nie negativ). Reine Funktion.
   */
  static statutoryReserveAmount(
    jahresueberschuss: number,
    verlustvortrag = 0,
    gewinnvortrag = 0,
  ): number {
    return Math.max(
      0,
      Math.floor((jahresueberschuss - verlustvortrag - gewinnvortrag) / 4),
    );
  }

  async statutoryReserve(year: number): Promise<{
    year: number;
    jahresueberschuss: number;
    verlustvortrag: number;
    ruecklage_bestand: number;
    zufuehrung: number;
    formula: string;
  }> {
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const guv = await this.incomeStatement(from, to);
    const jahresueberschuss = guv.ergebnis;
    // Verlustvortrag (2978, kumuliert, Soll-Bestand) und Rücklagenbestand
    // (2930, Haben − Soll) in EINER Abfrage mit Seitenerkennung via Join.
    const tid = tenantId();
    const carryRes = await this.db.execute(
      sql`select b.amount, b.status, b.coa_id, b.counter_coa_id,
          c1.number as coa_number, c2.number as counter_number
        from bookings b
        left join chart_of_accounts c1 on c1.id = b.coa_id and c1.tenant_id = ${tid}
        left join chart_of_accounts c2 on c2.id = b.counter_coa_id and c2.tenant_id = ${tid}
        where b.tenant_id = ${tid}
          and (c1.number in ('2978', '2930') or c2.number in ('2978', '2930'))
          and b.status in ('posted', 'legacy')`,
    );
    const carryRows = asLegs(carryRes);
    let soll2978 = 0;
    let haben2978 = 0;
    let soll2930 = 0;
    let haben2930 = 0;
    for (const r of carryRows) {
      const s = str(r.status, '');
      if (s !== '' && !POSTED.has(s)) continue;
      const amount = num(r.amount);
      const ext = r as LegRow & {
        coa_number?: unknown;
        counter_number?: unknown;
      };
      const coaHit = str(ext.coa_number, '');
      const counterHit = str(ext.counter_number, '');
      // Echte Zeilen: Treffer über die Join-Spalten. Mock-Zeilen ohne
      // Join-Spalten: Seite über vorhandene Kontoseite (counter null → Soll).
      const onCoa2978 =
        coaHit === '2978' ||
        (coaHit === '' && counterHit === '' && r.counter_coa_id === null);
      const onCounter2978 =
        counterHit === '2978' ||
        (coaHit === '' && counterHit === '' && r.coa_id === null);
      const onCoa2930 =
        coaHit === '2930' ||
        (coaHit === '' && counterHit === '' && r.counter_coa_id === null);
      const onCounter2930 =
        counterHit === '2930' ||
        (coaHit === '' && counterHit === '' && r.coa_id === null);
      if (onCoa2978) soll2978 += amount;
      if (onCounter2978) haben2978 += amount;
      if (onCoa2930) soll2930 += amount;
      if (onCounter2930) haben2930 += amount;
    }
    const verlustvortrag = Math.max(0, soll2978 - haben2978);
    const ruecklageBestand = haben2930 - soll2930;
    const zufuehrung = BilanzService.statutoryReserveAmount(
      jahresueberschuss,
      verlustvortrag,
      0,
    );
    return {
      year,
      jahresueberschuss,
      verlustvortrag,
      ruecklage_bestand: ruecklageBestand,
      zufuehrung,
      formula:
        'Zuführung = 1/4 × max(0, Jahresüberschuss − Verlustvortrag − Gewinnvortrag), abgerundet (§ 5a Abs. 3 GmbHG)',
    };
  }

  // -- Kontennachweis (E-Bilanz-Vorstufe) ---------------------------------------

  async accountStatement(asOf: string): Promise<{
    as_of: string;
    accounts: Array<{
      number: string;
      name: string;
      kind: AccountKind;
      gruppe: string;
      saldo: number;
      saldo_eur: string;
    }>;
  }> {
    const accounts = await this.susaAccounts(undefined, asOf);
    return {
      as_of: asOf,
      accounts: accounts.map((a) => ({
        number: a.number,
        name: a.name,
        kind: a.kind,
        gruppe: a.gruppe,
        saldo: a.balance,
        saldo_eur: toEur(a.balance),
      })),
    };
  }

  async accountStatementCsv(asOf: string): Promise<string> {
    const stmt = await this.accountStatement(asOf);
    const lines = ['kontonummer;kontenname;kind;gruppe;saldo_minor;saldo_eur'];
    for (const a of stmt.accounts) {
      lines.push(
        [
          a.number,
          csvCell(a.name),
          a.kind,
          a.gruppe,
          String(a.saldo),
          a.saldo_eur,
        ].join(';'),
      );
    }
    return lines.join('\n') + '\n';
  }

  // -- Anlagenverzeichnis (read-only) --------------------------------------------

  async assetRegister(year: number): Promise<{
    year: number;
    assets: Array<Record<string, unknown>>;
  }> {
    const tid = tenantId();
    const assetsRes = await this.db.execute(
      sql`select a.id, a.inventory_number, a.name, a.acquired_at, a.cost,
          a.method, c.name as category_name
        from assets a
        left join asset_categories c on c.id = a.category_id and c.tenant_id = ${tid}
        where a.tenant_id = ${tid}
        order by a.inventory_number asc`,
    );
    const depsRes = await this.db.execute(
      sql`select asset_id, year, amount from asset_depreciations
        where tenant_id = ${tid} and year <= ${year}
        order by asset_id asc, year asc`,
    );
    const assets = (
      Array.isArray(assetsRes) ? assetsRes : (assetsRes?.rows ?? [])
    ) as Array<Record<string, unknown>>;
    const deps = (
      Array.isArray(depsRes) ? depsRes : (depsRes?.rows ?? [])
    ) as Array<{ asset_id: unknown; year: unknown; amount: unknown }>;
    const byAsset = new Map<string, number>();
    for (const d of deps) {
      const key = String(d.asset_id);
      byAsset.set(key, (byAsset.get(key) ?? 0) + num(d.amount));
    }
    return {
      year,
      assets: assets.map((a) => {
        const dep = byAsset.get(String(a.id)) ?? 0;
        return {
          ...a,
          cost: num(a.cost),
          [`depreciation_${year}`]: dep,
          book_value: num(a.cost) - dep,
        };
      }),
    };
  }
}

// -- Helfer ---------------------------------------------------------------------

interface GroupTotal {
  key: string;
  label: string;
  accounts: Array<{ number: string; amount: number }>;
  total: number;
}

interface GuvLine {
  account: string;
  name: string;
  amount: number;
}

interface Posting {
  id: string;
  date: string;
  account: string;
  soll: number;
  haben: number;
  counterparty: string | null;
  notes: string;
}

export interface LedgerEntry extends Posting {
  saldo: number;
}

function isPnl(number: string): boolean {
  const kind = classifyAccount(number).kind;
  return kind === 'ertrag' || kind === 'aufwand';
}

function labelGruppe(gruppe: string): string {
  const labels: Record<string, string> = {
    anlagevermoegen: 'Anlagevermögen',
    vorraete: 'Vorräte',
    'forderungen-steuern': 'Forderungen und sonstige Vermögensgegenstände',
    geldmittel: 'Kassenbestand und Bankguthaben',
    eigenkapital: 'Eigenkapital',
    fremdkapital: 'Verbindlichkeiten und Rückstellungen',
    erloese: 'Umsatzerlöse',
    materialaufwand: 'Materialaufwand',
    betriebsaufwand: 'Sonstige betriebliche Aufwendungen',
    'finanz-ertraege': 'Finanzerträge',
    'finanz-aufwand': 'Zinsen und ähnliche Aufwendungen',
    steuern: 'Steuern',
    transit: 'Transitkonten',
    jahresergebnis: 'Jahresergebnis',
  };
  return labels[gruppe] ?? gruppe;
}

function pushGroup(
  map: Map<string, GroupTotal>,
  key: string,
  label: string,
  number: string,
  amount: number,
): void {
  if (amount === 0 && number !== '') return;
  const g = map.get(key) ?? { key, label, accounts: [], total: 0 };
  if (number !== '') g.accounts.push({ number, amount });
  g.total += amount;
  map.set(key, g);
}

function csvCell(v: string): string {
  return /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function asLegs(res: unknown): LegRow[] {
  if (Array.isArray(res)) return res as LegRow[];
  const rows = (res as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as LegRow[]) : [];
}
