import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ExportDatevQueryDto } from './dto';
import { ExportService } from './export.service';

// Auth comes from the global APP_GUARD (CONTRACT §3) — no controller guard.
@Controller('v1/export')
export class ExportController {
  constructor(private readonly exportService: ExportService) {}

  /**
   * DATEV-CSV (nur Entries; Split-Balance-Check: bankwirksame Splits ≠
   * Bankbetrag → 400 mit Datum/Betrag/Rest; Umbuchungen zählen nicht;
   * ungebuchte Bankzeilen blockieren nicht).
   */
  @Get('datev')
  async datev(
    @Query() query: ExportDatevQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, bytes } = await this.exportService.exportDatev(
      query.from,
      query.to,
    );
    res.set({
      'Content-Type': 'text/csv; charset=windows-1252',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(bytes.length),
    });
    res.send(bytes);
  }

  /** SQL-INSERT-Dump (Download). */
  @Get('db')
  async db(@Res() res: Response): Promise<void> {
    const { filename, sql } = await this.exportService.exportDb();
    const bytes = Buffer.from(sql, 'utf8');
    res.set({
      'Content-Type': 'application/sql; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(bytes.length),
    });
    res.send(bytes);
  }
}
