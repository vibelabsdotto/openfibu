import { Controller, Get, GoneException, Query, Res } from '@nestjs/common';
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

  /**
   * P0-02: Der generische SQL-INSERT-Volldump ist dauerhaft deaktiviert.
   * Er legte Auth-/Session-/OAuth-Daten offen und war nicht restorefähig.
   * Fach-Exporte (DATEV) bleiben verfügbar; GoBD-Z3-Export ist gesondert
   * geplant (P1-06). Explizites 410 statt 404, damit CLI-Nutzer den Grund
   * sehen.
   */
  @Get('db')
  db(): void {
    throw new GoneException(
      'Voll-Datenbankexport aus Sicherheitsgruenden deaktiviert (P0-02).',
    );
  }
}
