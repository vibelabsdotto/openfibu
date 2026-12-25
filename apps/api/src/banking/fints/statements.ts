import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { fail } from './errors';
import type { FintsAccount, FintsSource, FintsTransaction } from './types';

type Obj = Record<string, unknown>;
function obj(value: unknown): Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Obj)
    : {};
}
function list(value: unknown): unknown[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}
function at(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, key) => obj(v)[key], value);
}
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  return typeof obj(value)['#text'] === 'string'
    ? (obj(value)['#text'] as string)
    : '';
}
export function dateOnly(value: string): string {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  )
    fail('fints_parse_error');
  return value;
}
function xmlDate(value: unknown): string {
  const source = text(at(value, 'Dt')) || text(at(value, 'DtTm'));
  if (!/^\d{4}-\d{2}-\d{2}(?:$|T|[+-]\d{2}:\d{2}$)/.test(source))
    fail('fints_parse_error');
  return dateOnly(source.slice(0, 10));
}
export function decimal(value: string, debit = false): string {
  if (!/^\d{1,20}(?:[.,]\d{0,10})?$/.test(value)) fail('fints_parse_error');
  const normalized = value.replace(',', '.');
  return `${debit && /[1-9]/.test(normalized) ? '-' : ''}${normalized.endsWith('.') ? `${normalized}0` : normalized}`;
}
function scaled(value: string): bigint {
  const negative = value.startsWith('-');
  const [integer, fraction = ''] = value.replace(/^-/, '').split('.');
  const result =
    BigInt(integer) * 10_000_000_000n + BigInt(fraction.padEnd(10, '0'));
  return negative ? -result : result;
}
function currency(value: string): string {
  if (!/^[A-Z]{3}$/.test(value)) fail('fints_parse_error');
  return value;
}
function signedXml(
  amount: unknown,
  indicator: unknown,
): { amount: string; currency: string } {
  const sign = text(indicator);
  if (sign !== 'CRDT' && sign !== 'DBIT') fail('fints_parse_error');
  return {
    amount: decimal(text(amount), sign === 'DBIT'),
    currency: currency(text(obj(amount)['@_Ccy'])),
  };
}
function same(values: string[]): string {
  return new Set(values).size === 1 ? values[0] : '';
}
function base(source: FintsSource, index: number): FintsTransaction {
  return {
    account_key: source.account_key,
    source_key: source.source_key,
    source_index: index,
    booking_date: '',
    value_date: null,
    amount_eur: '',
    currency: '',
    counterparty_name: '',
    counterparty_iban: '',
    purpose: '',
    bank_reference: '',
    end_to_end_id: '',
    booked: true,
  };
}
function decodeXml(bytes: Buffer): string {
  const start = bytes.subarray(0, 256).toString('latin1');
  const encoding = /<\?xml[^>]*encoding\s*=\s*['"]([^'"]+)['"]/i
    .exec(start)?.[1]
    .toLowerCase();
  if (
    encoding &&
    !['utf-8', 'utf8', 'iso-8859-1', 'latin1', 'windows-1252'].includes(
      encoding,
    )
  )
    fail('fints_parse_error');
  try {
    return new TextDecoder(
      encoding === 'iso-8859-1' || encoding === 'latin1'
        ? 'windows-1252'
        : encoding || 'utf-8',
      { fatal: true },
    ).decode(bytes);
  } catch {
    return fail('fints_parse_error');
  }
}
type CamtPages = Map<string, { next: number; complete: boolean }>;
function recordPage(
  pages: CamtPages | undefined,
  id: string,
  pagination: unknown,
): void {
  const p = obj(pagination);
  if (!Object.keys(p).length) return;
  const number = text(p.PgNb),
    last = text(p.LastPgInd);
  if (
    !id ||
    id.endsWith(':') ||
    !/^[1-9]\d{0,3}$/.test(number) ||
    !['true', 'false'].includes(last)
  )
    fail('fints_parse_error');
  const previous = pages?.get(id);
  if (Number(number) !== (previous?.next ?? 1) || previous?.complete)
    fail('fints_parse_error');
  if (!pages && last !== 'true') fail('fints_parse_error');
  pages?.set(id, { next: Number(number) + 1, complete: last === 'true' });
}
export function parseCamtBatch(
  sources: FintsSource[],
  account: FintsAccount,
): FintsTransaction[] {
  const pages: CamtPages = new Map();
  const rows = sources.flatMap((source) => parseCamt(source, account, pages));
  if ([...pages.values()].some((page) => !page.complete))
    fail('fints_parse_error');
  return rows;
}
function camtDocument(bytes: Buffer): { header: Obj; reports: unknown[] } {
  const xml = decodeXml(bytes);
  if (
    xml.length > 12 * 1024 * 1024 ||
    /<!DOCTYPE|<!ENTITY/i.test(xml) ||
    XMLValidator.validate(xml) !== true
  )
    fail('fints_parse_error');
  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
    allowBooleanAttributes: false,
  });
  let root: Obj;
  try {
    root = obj(parser.parse(xml));
  } catch {
    return fail('fints_parse_error');
  }
  const doc = obj(root.Document);
  const container = obj(doc.BkToCstmrAcctRpt ?? doc.BkToCstmrStmt);
  const reports = list(container.Rpt ?? container.Stmt);
  if (!reports.length) fail('fints_parse_error');
  return { header: obj(container.GrpHdr), reports };
}
/** Every account named in the file, once each. Empty when a report has no IBAN. */
export function camtIbans(bytes: Buffer): string[] {
  const ibans = camtDocument(bytes).reports.map((report) =>
    text(at(report, 'Acct.Id.IBAN')),
  );
  return ibans.includes('') ? [] : [...new Set(ibans)];
}
export function parseCamt(
  source: FintsSource,
  account: FintsAccount,
  pages?: CamtPages,
): FintsTransaction[] {
  const { header, reports } = camtDocument(source.bytes);
  recordPage(pages, `message:${text(header.MsgId)}`, header.MsgPgntn);
  const rows: FintsTransaction[] = [];
  for (const report of reports) {
    const iban = text(at(report, 'Acct.Id.IBAN'));
    const accountNumber = text(at(report, 'Acct.Id.Othr.Id'));
    if (
      !(iban && iban === account.iban) &&
      !(accountNumber && accountNumber === account.account_number)
    )
      fail('fints_parse_error');
    const reportCurrency = text(at(report, 'Acct.Ccy'));
    if (reportCurrency && reportCurrency !== account.currency)
      fail('fints_parse_error');
    recordPage(
      pages,
      `report:${text(obj(report).Id)}`,
      obj(report).RptPgntn ?? obj(report).StmtPgntn,
    );
    for (const entry of list(obj(report).Ntry)) {
      const e = obj(entry);
      const money = signedXml(e.Amt, e.CdtDbtInd);
      const status = text(e.Sts) || text(at(e, 'Sts.Cd'));
      if (!['BOOK', 'PDNG', 'INFO'].includes(status)) fail('fints_parse_error');
      const details = list(e.NtryDtls).flatMap((v) => list(obj(v).TxDtls));
      // One Ntry is one booked bank movement. Never repeat its aggregate amount
      // for each TxDtls. Preserve all descriptions and verify explicit totals.
      const detailMoney = details.map(
        (d) => at(d, 'AmtDtls.TxAmt.Amt') ?? obj(d).Amt,
      );
      if (details.length > 1 && detailMoney.some((v) => v !== undefined)) {
        if (detailMoney.some((v) => v === undefined)) fail('fints_parse_error');
        const totals = detailMoney.map((v, i) =>
          signedXml(v, obj(details[i]).CdtDbtInd ?? e.CdtDbtInd),
        );
        if (
          totals.some((v) => v.currency !== money.currency) ||
          totals.reduce((n, v) => n + scaled(v.amount), 0n) !==
            scaled(money.amount)
        )
          fail('fints_parse_error');
      }
      const party = text(e.CdtDbtInd) === 'DBIT' ? 'Cdtr' : 'Dbtr';
      const names = details.map(
        (d) =>
          text(at(d, `RltdPties.${party}.Nm`)) ||
          text(at(d, `RltdPties.${party}.Pty.Nm`)),
      );
      const ibans = details.map((d) =>
        text(at(d, `RltdPties.${party}Acct.Id.IBAN`)),
      );
      const purposes = details.flatMap((d) =>
        list(at(d, 'RmtInf.Ustrd')).map(text),
      );
      purposes.push(
        ...details.map((d) => text(obj(d).AddtlTxInf)),
        text(e.AddtlNtryInf),
      );
      const row = base(source, rows.length);
      row.booking_date = xmlDate(e.BookgDt);
      row.value_date = e.ValDt === undefined ? null : xmlDate(e.ValDt);
      row.amount_eur = money.amount;
      row.currency = money.currency;
      row.booked = status === 'BOOK';
      row.counterparty_name = same(names);
      row.counterparty_iban = same(ibans);
      row.purpose = purposes.filter(Boolean).join('\n');
      row.bank_reference =
        text(e.AcctSvcrRef) ||
        (details.length === 1 ? text(at(details[0], 'Refs.AcctSvcrRef')) : '');
      row.end_to_end_id =
        details.length === 1 ? text(at(details[0], 'Refs.EndToEndId')) : '';
      rows.push(row);
      if (rows.length > 100_000) fail('fints_limit_exceeded');
    }
  }
  return rows;
}
function mtDate(raw: string): string {
  if (!/^\d{6}$/.test(raw)) fail('fints_parse_error');
  return dateOnly(`20${raw.slice(0, 2)}-${raw.slice(2, 4)}-${raw.slice(4, 6)}`);
}
function mtPurpose(row: FintsTransaction, value: string): void {
  const joined = value.replace(/\r?\n/g, '');
  const structured = /^\d{3}\?\d{2}/.test(joined);
  if (!structured) {
    row.purpose = joined;
    return;
  }
  const parts = [...joined.matchAll(/\?(\d{2})([^?]*)/g)];
  row.purpose = parts
    .filter(
      (v) =>
        (Number(v[1]) >= 20 && Number(v[1]) <= 29) ||
        (Number(v[1]) >= 60 && Number(v[1]) <= 63),
    )
    .map((v) => v[2])
    .join('');
  row.counterparty_name = parts
    .filter((v) => ['32', '33'].includes(v[1]))
    .map((v) => v[2])
    .join('');
  const remote = parts.find((v) => v[1] === '31')?.[2] || '';
  row.counterparty_iban = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(remote)
    ? remote
    : '';
  row.end_to_end_id =
    /(?:^|\s)EREF\+(.+?)(?=\s[A-Z]{4}\+|$)/.exec(row.purpose)?.[1] || '';
}
export function parseMt940(
  source: FintsSource,
  account: FintsAccount,
): FintsTransaction[] {
  const raw = source.bytes.toString('latin1').replace(/\r\n/g, '\n');
  const matches = [
    ...raw.matchAll(/(?:^|\n):(\d{2}[A-Z]?):([^]*?)(?=\n:\d{2}[A-Z]?:|$)/g),
  ];
  if (
    !matches.length ||
    raw.slice(0, matches[0].index).trim() ||
    !raw.trimStart().startsWith(':20:')
  )
    fail('fints_parse_error');
  const rows: FintsTransaction[] = [];
  let currentCurrency = '',
    seenAccount = false,
    opened = false,
    closed = false,
    started = false;
  let sequence:
    { statement: number; page: number; explicitPage: boolean } | undefined;
  // A closed page is not necessarily a complete statement. Carry 62M forward
  // across :20: boundaries until the ordered chain reaches 62F.
  let continuation:
    | {
        statement: number;
        next: number;
        date: string;
        amount: bigint;
        currency: string;
      }
    | undefined;
  let last: FintsTransaction | undefined;
  for (const match of matches) {
    const tag = match[1],
      value = match[2].replace(/\n-$/, '').trimEnd();
    if (tag === '20') {
      if (started && (!opened || !closed || !seenAccount))
        fail('fints_parse_error');
      started = true;
      seenAccount = false;
      opened = false;
      closed = false;
      currentCurrency = '';
      sequence = undefined;
      last = undefined;
      if (!value || value.includes('\n')) fail('fints_parse_error');
    } else if (tag === '25') {
      if (seenAccount || sequence || opened) fail('fints_parse_error');
      // German MT940 normally uses BLZ/account or the IBAN. Refuse mismatches.
      const number = value.split('/').at(-1)?.replace(/^0+/, '') || '';
      if (
        value !== account.iban &&
        number !== account.account_number.replace(/^0+/, '')
      )
        fail('fints_parse_error');
      seenAccount = true;
    } else if (tag === '28C' || tag === '28') {
      if (!seenAccount || sequence || opened) fail('fints_parse_error');
      const number = /^(\d{1,5})(?:\/(\d{1,5}))?$/.exec(value);
      if (!number) fail('fints_parse_error');
      sequence = {
        statement: Number(number[1]),
        page: number[2] === undefined ? 1 : Number(number[2]),
        explicitPage: number[2] !== undefined,
      };
      if (
        sequence.page !== (continuation?.next ?? 1) ||
        (continuation && sequence.statement !== continuation.statement)
      )
        fail('fints_parse_error');
    } else if (['60F', '60M', '62F', '62M', '64', '65'].includes(tag)) {
      const balance = /^([CD])(\d{6})([A-Z]{3})(\d+,\d*)$/.exec(value);
      if (!balance) fail('fints_parse_error');
      const date = mtDate(balance[2]);
      const amount = scaled(decimal(balance[4], balance[1] === 'D'));
      if (tag.startsWith('60')) {
        if (
          opened ||
          !seenAccount ||
          !sequence ||
          tag !== (continuation ? '60M' : '60F')
        )
          fail('fints_parse_error');
        if (
          continuation &&
          (date !== continuation.date ||
            amount !== continuation.amount ||
            balance[3] !== continuation.currency)
        )
          fail('fints_parse_error');
        opened = true;
        currentCurrency = currency(balance[3]);
      }
      if (balance[3] !== currentCurrency) fail('fints_parse_error');
      if (tag.startsWith('62')) {
        if (!opened || closed || !sequence) fail('fints_parse_error');
        if (tag === '62M' && !sequence.explicitPage) fail('fints_parse_error');
        closed = true;
        continuation =
          tag === '62M'
            ? {
                statement: sequence.statement,
                next: sequence.page + 1,
                date,
                amount,
                currency: currentCurrency,
              }
            : undefined;
      }
      if ((tag === '64' || tag === '65') && !closed) fail('fints_parse_error');
    } else if (tag === '61') {
      if (!opened || closed || !seenAccount) fail('fints_parse_error');
      const tx =
        /^(\d{6})(\d{4})?(RC|RD|C|D)([A-Z])?(\d+,\d*)([A-Z][A-Z0-9]{3})([^/\n]+)(?:\/\/([^\n]+))?(?:\n([^]*))?$/.exec(
          value,
        );
      if (!tx) fail('fints_parse_error');
      last = base(source, rows.length);
      last.value_date = mtDate(tx[1]);
      last.booking_date = last.value_date;
      if (tx[2]) {
        const valueYear = Number(last.value_date.slice(0, 4));
        const valueMonth = Number(last.value_date.slice(5, 7));
        const month = Number(tx[2].slice(0, 2));
        const year =
          month - valueMonth > 6
            ? valueYear - 1
            : valueMonth - month > 6
              ? valueYear + 1
              : valueYear;
        last.booking_date = dateOnly(
          `${year}-${tx[2].slice(0, 2)}-${tx[2].slice(2, 4)}`,
        );
      }
      last.amount_eur = decimal(tx[5], tx[3] === 'D' || tx[3] === 'RC');
      last.currency = currentCurrency;
      last.bank_reference = tx[8] || '';
      last.purpose = tx[9] || '';
      rows.push(last);
    } else if (tag === '86') {
      if (!last || closed) fail('fints_parse_error');
      mtPurpose(last, value);
    } else if (!['21', '90C', '90D'].includes(tag)) {
      fail('fints_parse_error');
    }
    if (rows.length > 100_000) fail('fints_limit_exceeded');
  }
  if (!started || !opened || !closed || !seenAccount || continuation)
    fail('fints_parse_error');
  return rows;
}
