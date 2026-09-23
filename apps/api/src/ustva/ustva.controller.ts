import { Controller, Get, Query } from '@nestjs/common';
import { UstvaService } from './ustva.service';
import { INCOMING_SERVICE_CASES, USTVA_MAPPING_VERSION } from '../common/tax';

@Controller('v1/ustva')
export class UstvaController {
  constructor(private readonly ustva: UstvaService) {}

  /**
   * Arbeitsnachweis je Kalendermonat (`?month=YYYY-MM&method=soll|ist`).
   * Keine ELSTER-Abgabe — dafür `snapshot_hash` zur Ablage bei der
   * externen Meldung aufbewahren.
   */
  @Get('cases')
  cases() {
    return {
      mapping_version: USTVA_MAPPING_VERSION,
      incoming_services: INCOMING_SERVICE_CASES,
      evidence_required: true,
      actual_contract_classification: 'user-declared-not-verified',
      transmission: false,
    };
  }

  @Get('preview')
  preview(@Query('month') month: string, @Query('method') method?: string) {
    // Die Vorschau bezieht aktive Entwürfe ein und weist sie getrennt aus.
    return this.ustva.preview(month, method ?? 'soll', true);
  }
}
