import { Controller, Get, Query } from '@nestjs/common';
import { UstvaService } from './ustva.service';

@Controller('v1/ustva')
export class UstvaController {
  constructor(private readonly ustva: UstvaService) {}

  /**
   * Arbeitsnachweis je Kalendermonat (`?month=YYYY-MM&method=soll|ist`).
   * Keine ELSTER-Abgabe — dafür `snapshot_hash` zur Ablage bei der
   * externen Meldung aufbewahren.
   */
  @Get('preview')
  preview(@Query('month') month: string, @Query('method') method?: string) {
    return this.ustva.preview(month, method ?? 'soll');
  }
}
