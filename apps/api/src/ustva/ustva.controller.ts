import { Controller, Get, Query } from '@nestjs/common';
import { UstvaService } from './ustva.service';
import { INCOMING_SERVICE_CASES, USTVA_MAPPING_VERSION } from '../common/tax';
import { ustvaOfficialForm2026 } from './official-form-2026';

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
  async preview(
    @Query('month') month: string,
    @Query('method') method?: string,
  ) {
    // Die Vorschau bezieht aktive Entwürfe ein und weist sie getrennt aus.
    // official_form ist eine abgeleitete Sicht und nicht Teil des Fingerprints.
    const sums = await this.ustva.preview(month, method ?? 'soll', true);
    return { ...sums, official_form: ustvaOfficialForm2026(sums) };
  }
}
