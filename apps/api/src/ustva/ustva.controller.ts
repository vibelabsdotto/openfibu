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
import { INCOMING_SERVICE_CASES, USTVA_MAPPING_VERSION } from '../common/tax';
import { ustvaOfficialForm2026 } from './official-form-2026';
import { USTVA_FORM_YEARS } from './form-years';
import {
  buildUstvaElsterXml,
  deriveElsterTaxState,
  elsterDate,
  elsterTaxNumber,
  encodeLatin9,
  ElsterExportError,
} from './elster-xml';

const flag = (...values: Array<string | undefined>) =>
  values.some((v) => v === 'true' || v === '1');

@Controller('v1/ustva')
export class UstvaController {
  constructor(private readonly ustva: UstvaService) {}

  /**
   * Arbeitsnachweis je Kalendermonat (`?month=YYYY-MM&method=soll|ist`).
   * Ohne `method` gilt das Unternehmensprofil, ohne Profil `soll`.
   * Keine ELSTER-Abgabe — dafür `snapshot_hash` zur Ablage bei der
   * externen Meldung aufbewahren.
   */
  @Get('cases')
  cases() {
    return {
      mapping_version: USTVA_MAPPING_VERSION,
      // Jahre mit amtlichem Vordruck; spätere Jahre → 409 official_form_unavailable.
      supported_years: [...USTVA_FORM_YEARS],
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
    const sums = await this.ustva.preview(
      month,
      method ?? (await this.ustva.defaultMethod(month)),
      true,
    );
    // source_labels: Anzeigeangaben je Quelle, ebenfalls außerhalb des Fingerprints.
    const source_labels = await this.ustva.sourceLabels(
      sums.source_rows.map((row) => row.id),
    );
    return {
      ...sums,
      official_form: ustvaOfficialForm2026(sums),
      source_labels,
    };
  }

  /**
   * ELSTER-XML zum Import in Mein ELSTER (Datenübernahme → XML-Import), rein
   * lesend aus `official_form`. Keine Übermittlung. Gesperrte Vorschau wird nie
   * exportiert; Entwürfe nur mit `allow_drafts=true`, Berichtigung (Kz 10) nur
   * mit `corrected=true`. `tax_state` bestimmt das Steuernummernschema; ohne
   * Angabe leitet die API es aus Steuernummer und PLZ des Firmenprofils ab.
   */
  @Get('export')
  async export(
    @Res() res: Response,
    @Query('month') month: string,
    @Query('method') method?: string,
    @Query('format') format?: string,
    @Query('tax_state') taxState?: string,
    @Query('tax-state') taxStateCli?: string,
    @Query('allow_drafts') allowDrafts?: string,
    @Query('allow-drafts') allowDraftsCli?: string,
    @Query('corrected') corrected?: string,
    @Query('include_kz83') includeKz83?: string,
    @Query('include-kz83') includeKz83Cli?: string,
    @Query('company_id') companyId?: string,
    @Query('company-id') companyIdCli?: string,
  ): Promise<void> {
    if ((format ?? 'elster-xml') !== 'elster-xml')
      throw new BadRequestException({ error: 'unsupported_format' });
    const sums = await this.ustva.preview(
      month,
      method ?? (await this.ustva.defaultMethod(month)),
      true,
    );
    const form = ustvaOfficialForm2026(sums);
    if (!form)
      throw new ConflictException({ error: 'official_form_unavailable' });
    if (form.blocked)
      throw new ConflictException({
        error: 'ustva_blocked',
        blocking_reasons: form.blocking_reasons,
      });
    if (form.contains_drafts && !flag(allowDrafts, allowDraftsCli))
      throw new ConflictException({ error: 'contains_drafts' });
    const contactId = companyId ?? companyIdCli;
    if (
      contactId !== undefined &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        contactId,
      )
    )
      throw new BadRequestException({ error: 'invalid_company_id' });
    const company = await this.ustva.ownCompany(contactId);
    try {
      const xml = buildUstvaElsterXml({
        form,
        company,
        taxNumber13: elsterTaxNumber(
          company.tax_number,
          (
            taxState ??
            taxStateCli ??
            deriveElsterTaxState(company.tax_number, company.zip) ??
            ''
          ).toUpperCase(),
        ),
        created: elsterDate(new Date()),
        corrected: flag(corrected),
        includeKz83: flag(includeKz83, includeKz83Cli),
      });
      const body = encodeLatin9(xml);
      res.setHeader('Content-Type', 'application/xml; charset=ISO-8859-15');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="ustva-${form.period}-elster.xml"`,
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'X-OpenFibu-Contains-Drafts',
        form.contains_drafts ? 'true' : 'false',
      );
      res.setHeader('X-OpenFibu-Source-Snapshot', form.source_snapshot_hash);
      // Kz 83 steht nicht in der Datei; zum Abgleich mit ELSTERs eigener Rechnung.
      res.setHeader(
        'X-OpenFibu-Kz83',
        form.fields.find((f) => f.kz === '83')?.value ?? '',
      );
      res.send(body);
    } catch (error) {
      if (error instanceof ElsterExportError)
        throw new BadRequestException({ error: error.code, ...error.detail });
      throw error;
    }
  }
}
