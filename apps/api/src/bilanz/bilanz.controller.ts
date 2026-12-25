import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { BilanzService } from './bilanz.service';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_RE = /^\d{4}$/;

function needDate(v: string | undefined, name: string): string {
  if (!v || !DATE_RE.test(v)) {
    throw new BadRequestException({ error: `bad_${name}` });
  }
  return v;
}

/**
 * UG-Abschlussberichte (P0-10/P1-10, CONTRACT §4): SuSa, Kontenblatt,
 * Bilanz, GuV, gesetzliche Rücklage, Kontennachweis (E-Bilanz-Vorstufe)
 * und Anlagenverzeichnis. Alle Beträge Minor Units (Cent-Basis ×100).
 */
// Auth comes from the global APP_GUARD (CONTRACT §3) — no controller guard.
@Controller('v1/reports')
export class BilanzController {
  constructor(private readonly bilanz: BilanzService) {}

  /**
   * Summen-/Saldenliste zum Stichtag (`?as-of=YYYY-MM-DD`). Optional
   * `include_drafts=true`: Vorschau inklusive aktiver Entwürfe wie
   * `/v1/dashboard`; Default bleibt nur festgeschrieben. `excluded_drafts`
   * nennt in beiden Fällen die Entwürfe, die nicht mitzählen.
   */
  @Get('trial-balance')
  trialBalance(
    @Query('as-of') asOf?: string,
    @Query('include_drafts') includeDrafts?: string,
  ) {
    if (
      includeDrafts !== undefined &&
      includeDrafts !== 'true' &&
      includeDrafts !== 'false'
    )
      throw new BadRequestException({ error: 'bad_include_drafts' });
    return this.bilanz.trialBalanceReport(
      needDate(asOf, 'as_of'),
      includeDrafts === 'true',
    );
  }

  /** Kontenblatt (`?account=1800&from=&to=`). */
  @Get('ledger')
  ledger(
    @Query('account') account?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    if (!account) throw new BadRequestException({ error: 'bad_account' });
    return this.bilanz.ledger(account, from ?? '', to ?? '');
  }

  /** Bilanz zum Stichtag (`?as-of=YYYY-MM-DD`). */
  @Get('balance-sheet')
  balanceSheet(@Query('as-of') asOf?: string) {
    return this.bilanz.balanceSheet(needDate(asOf, 'as_of'));
  }

  /** GuV für den Zeitraum (`?from=&to=`). */
  @Get('income-statement')
  incomeStatement(@Query('from') from?: string, @Query('to') to?: string) {
    return this.bilanz.incomeStatement(
      needDate(from, 'from'),
      needDate(to, 'to'),
    );
  }

  /** Gesetzliche Rücklage § 5a Abs. 3 GmbHG (`?year=YYYY`). */
  @Get('statutory-reserve')
  statutoryReserve(@Query('year') year?: string) {
    if (!year || !YEAR_RE.test(year)) {
      throw new BadRequestException({ error: 'bad_year' });
    }
    return this.bilanz.statutoryReserve(Number(year));
  }

  /**
   * Unverdichteter Kontennachweis (E-Bilanz-Vorstufe, `?as-of=&format=`).
   * format=csv liefert text/csv, sonst JSON.
   */
  @Get('account-statement')
  async accountStatement(
    @Query('as-of') asOf?: string,
    @Query('format') format?: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const day = needDate(asOf, 'as_of');
    if ((format ?? 'json') === 'csv') {
      res?.type('text/csv; charset=utf-8');
      return this.bilanz.accountStatementCsv(day);
    }
    return this.bilanz.accountStatement(day);
  }

  /** Anlagenverzeichnis read-only (`?year=YYYY`). */
  @Get('asset-register')
  assetRegister(@Query('year') year?: string) {
    if (!year || !YEAR_RE.test(year)) {
      throw new BadRequestException({ error: 'bad_year' });
    }
    return this.bilanz.assetRegister(Number(year));
  }
}
