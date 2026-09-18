import { Controller, Get } from '@nestjs/common';
import { ExportService } from './export.service';

// Auth comes from the global APP_GUARD (CONTRACT §3) — no controller guard.
@Controller('v1/export')
export class ExportController {
  constructor(private readonly exportService: ExportService) {}

  /**
   * P1-06: GoBD-Z3-Datenexport (JSON-Bundle: Datenbeschreibung,
   * Stammdaten + Historie, Journal, Audit-Events, Beziehungen,
   * Originalbelege, Manifest mit SHA-256).
   */
  @Get('z3')
  z3() {
    return this.exportService.exportZ3();
  }
}
