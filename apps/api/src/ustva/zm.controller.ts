import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { UstvaService } from './ustva.service';
import { zmCsv, zmReport } from './zm';

const flag = (...values: Array<string | undefined>) =>
  values.some((v) => v === 'true' || v === '1');

/**
 * Zusammenfassende Meldung (§ 18a UStG), rein lesend aus derselben
 * Journal-Berechnung wie die UStVA-Vorschau. Keine Übermittlung an das BZSt.
 * `period` ist ein Kalendervierteljahr (2026-Q4) oder ein Monat (2026-11).
 */
@Controller('v1/zm')
export class ZmController {
  constructor(private readonly ustva: UstvaService) {}

  @Get('preview')
  async preview(@Query('period') period: string) {
    // Leistungen nach § 3a Abs. 2 sind Journalbuchungen; die Besteuerungsart
    // der Rechnungsquellen spielt für die ZM keine Rolle.
    return zmReport(await this.ustva.preview(period, 'soll', true));
  }

  /** ELSTER-CSV für Mein ELSTER bzw. BZStOnline. Gesperrte Stände nie, Entwürfe nur ausdrücklich. */
  @Get('export')
  async export(
    @Res() res: Response,
    @Query('period') period: string,
    @Query('format') format?: string,
    @Query('allow_drafts') allowDrafts?: string,
    @Query('allow-drafts') allowDraftsCli?: string,
  ): Promise<void> {
    if ((format ?? 'elster-csv') !== 'elster-csv')
      throw new BadRequestException({ error: 'unsupported_format' });
    const report = zmReport(await this.ustva.preview(period, 'soll', true));
    if (report.blocked)
      throw new ConflictException({
        error: 'zm_blocked',
        blocking_reasons: report.blocking_reasons,
      });
    if (report.contains_drafts && !flag(allowDrafts, allowDraftsCli))
      throw new ConflictException({ error: 'contains_drafts' });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="zm-${report.period}-elster.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'X-OpenFibu-Contains-Drafts',
      report.contains_drafts ? 'true' : 'false',
    );
    res.setHeader('X-OpenFibu-Source-Snapshot', report.source_snapshot_hash);
    res.send(zmCsv(report));
  }
}
