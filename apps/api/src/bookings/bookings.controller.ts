import {
  BadRequestException,
  ForbiddenException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { isUUID } from 'class-validator';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { BookingsService } from './bookings.service';
import type { JournalQuery } from './journal-read';
import type { BankTransactionQuery } from './bank-read';
import { offeredCases } from '../common/capital-cases';
import { TAX_CASES, TAX_MODEL_VERSION } from '../common/tax-cases';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { taxProperties } from '../legal-forms/profile';
import {
  CapitalClassificationDto,
  BookingEvidenceDto,
  BookingCapturePolicyDto,
  CreateBookingDto,
  CreateBookingEntryDto,
  AssignBankEntryDto,
  KontierungPreviewDto,
  KontierungDto,
  LinkDocumentDto,
  PostingDto,
  PostingPreviewDto,
  ReverseBookingDto,
  UpdateBookingDto,
} from './dto';

@Controller('v1/bookings')
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly legalForms: LegalFormsService,
  ) {}

  /** `offered` is false for cases that do not fit the legal form of today. */
  @Get('tax-cases')
  async taxCases() {
    const current = await this.legalForms.profileOn();
    return {
      model_version: TAX_MODEL_VERSION,
      cases: offeredCases(
        TAX_CASES,
        current && {
          capital: current.form.capital,
          charitable: current.profile.charitable,
          private_accounts:
            taxProperties(current.profile)?.private_accounts ?? false,
        },
      ),
    };
  }

  @Get('journal')
  journal(@Query() query: JournalQuery) {
    return this.bookings.journal(query);
  }

  @Get('journal/:id')
  journalDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookings.journalDetail(id);
  }

  @Post('posting-preview')
  @HttpCode(200)
  postingPreview(@Body() dto: PostingPreviewDto) {
    return this.bookings.postingPreview(dto.ids);
  }

  @Post('posting')
  @HttpCode(200)
  posting(@Body() dto: PostingDto, @Auth() auth: AuthContext) {
    return this.bookings.posting(dto, auth.email);
  }

  @Get('posting/:key')
  async postingStatus(
    @Param('key', ParseUUIDPipe) key: string,
    @Res() response: Response,
  ) {
    response.json(await this.bookings.postingStatus(key));
  }

  @Get()
  list(
    @Query('type') type?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('coa') coa?: string,
    @Query('contact') contact?: string,
    @Query('currency') currency?: string,
    @Query('min') min?: string,
    @Query('max') max?: string,
    @Query('include_counter') include_counter?: string,
    @Query('archived') archived?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.bookings.list({
      type,
      from,
      to,
      coa,
      contact,
      currency,
      min,
      max,
      include_counter,
      archived,
      page,
      limit,
    });
  }

  /**
   * Tabellenfähige Bankliste und Einzeldetail (additiv). Beide Routen sind
   * statisch bzw. nutzen `:id` mit explizitem Präfix und stehen vor den
   * generischen `:id`-Routen, damit kein Param-Pfad sie abfängt.
   */
  @Get('bank-transactions')
  bankTransactions(@Query() query: BankTransactionQuery) {
    return this.bookings.bankTransactions(query);
  }

  @Get('bank-transactions/:id')
  bankTransaction(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookings.bankTransaction(id);
  }

  /**
   * Zuordnung eines geeigneten Entwurfs an eine Bankquelle. Die Kandidaten
   * sind eine Auswahlliste; der Schreibbefehl prüft erneut.
   */
  @Get('bank-transactions/:id/candidates')
  bankTransactionCandidates(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookings.bankTransactionCandidates(id);
  }

  @Post('bank-transactions/:id/entries')
  @HttpCode(201)
  assignBankEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignBankEntryDto,
    @Auth() auth: AuthContext,
  ) {
    return this.bookings.assignBankEntry(id, dto.entry_id, auth.email);
  }

  /** Schreibfreie Prüfung eines noch nicht gespeicherten Kontierungsentwurfs. */
  @Post('kontierung-preview')
  @HttpCode(200)
  kontierungPreview(@Body() dto: KontierungPreviewDto) {
    return this.bookings.kontierungPreview(dto);
  }

  @Post('kontierung')
  @HttpCode(201)
  kontierung(@Body() dto: KontierungDto, @Auth() auth: AuthContext) {
    return this.bookings.kontierung(dto, auth.email);
  }

  @Get('kontierung/:key')
  async kontierungStatus(
    @Param('key', ParseUUIDPipe) key: string,
    @Res() response: Response,
  ) {
    response.json(await this.bookings.kontierungStatus(key));
  }

  @Get('controls')
  controls(@Query('from') from?: string, @Query('to') to?: string) {
    return this.bookings.controls(from, to);
  }

  @Get('capture-policy')
  async capturePolicy(@Res() response: Response) {
    // Nest otherwise turns null into an empty body; clients expect JSON null.
    response.json(await this.bookings.capturePolicy());
  }

  @Post('capture-policy')
  @HttpCode(201)
  createCapturePolicy(
    @Body() dto: BookingCapturePolicyDto,
    @Auth() auth: AuthContext,
  ) {
    this.assertOwner(auth);
    return this.bookings.createCapturePolicy(dto);
  }

  @Get(':id/capital-classification/preview')
  capitalClassificationPreview(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookings.capitalClassificationPreview(id);
  }

  @Get(':id/capital-classification')
  async capitalClassification(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    response.json(await this.bookings.capitalClassification(id));
  }

  @Post(':id/capital-classification')
  @HttpCode(201)
  classifyCapital(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CapitalClassificationDto,
    @Auth() auth: AuthContext,
  ) {
    this.assertOwner(auth);
    return this.bookings.classifyCapital(id, dto, auth.email);
  }

  @Get(':id/evidence')
  evidenceReviews(@Param('id') id: string) {
    return this.bookings.evidenceReviews(id);
  }

  @Post(':id/evidence')
  @HttpCode(201)
  evidence(
    @Param('id') id: string,
    @Body() dto: BookingEvidenceDto,
    @Auth() auth: AuthContext,
  ) {
    if (dto.kind !== 'original') this.assertOwner(auth);
    return this.bookings.evidence(id, dto, auth.email);
  }

  private assertOwner(auth: AuthContext) {
    if (auth.role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    if (
      auth.via === 'token' &&
      (!auth.scopes?.includes('write') || !auth.scopes.includes('admin'))
    )
      throw new ForbiddenException({ error: 'insufficient_scope' });
  }

  /** Read-only Kontierungsvorschlag — VOR `:id`, damit kein Param. */
  @Get('suggest')
  suggest(@Query('bank_id') bank_id: string) {
    return this.bookings.suggest(bank_id);
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateBookingDto, @Auth() auth: AuthContext) {
    return this.bookings.create(dto, auth.email);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.bookings.get(id);
  }

  @Put(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBookingDto,
    @Auth() auth: AuthContext,
  ) {
    return this.bookings.update(id, dto, auth.email);
  }

  @Delete(':id')
  @HttpCode(200)
  delete(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.bookings.delete(id, auth.email);
  }

  /** Entwurf festschreiben (draft → posted). */
  @Post(':id/post')
  @HttpCode(200)
  post(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext) {
    return this.bookings.post(id, auth.email);
  }

  /** Storno per Gegenbuchung (nur posted, nur offene Periode). */
  @Post(':id/reverse')
  @HttpCode(201)
  reverse(
    @Param('id') id: string,
    @Body() dto: ReverseBookingDto,
    @Auth() auth: AuthContext,
  ) {
    return this.bookings.reverse(id, auth.email, dto.reason);
  }

  @Post(':id/entries')
  @HttpCode(201)
  addEntry(
    @Param('id') id: string,
    @Body() dto: CreateBookingEntryDto,
    @Auth() auth: AuthContext,
  ) {
    return this.bookings.addEntry(id, dto, auth.email);
  }

  @Post(':id/documents')
  @HttpCode(201)
  linkDocument(@Param('id') id: string, @Body() dto: LinkDocumentDto) {
    return this.bookings.linkDocument(id, dto.document_id);
  }

  /**
   * Verknüpfung lösen. Die Beleg-ID kommt genau einmal: im Body
   * `{document_id}` oder als `?document_id=…`. Der Body ist bewusst
   * `unknown`, sonst prüft die globale ValidationPipe einen leeren Body
   * als `LinkDocumentDto` und die Query-Form scheitert vorher mit 400.
   */
  @Delete(':id/documents')
  @HttpCode(200)
  unlinkDocument(
    @Param('id') id: string,
    @Body() body: unknown,
    @Query('document_id') queryDocumentId?: unknown,
  ) {
    return this.bookings.unlinkDocument(
      id,
      unlinkDocumentId(body, queryDocumentId),
    );
  }
}

/** Genau eine UUID aus Body oder Query, sonst `400 bad_request` mit Text. */
function unlinkDocumentId(body: unknown, query: unknown): string {
  const bad = (message: string) =>
    new BadRequestException({ error: 'bad_request', message });
  let fromBody: unknown;
  if (body !== undefined && body !== null) {
    if (typeof body !== 'object' || Array.isArray(body))
      throw bad('Der Body muss ein Objekt {document_id} sein.');
    if (Object.keys(body).some((key) => key !== 'document_id'))
      throw bad('Der Body kennt nur das Feld document_id.');
    fromBody = (body as { document_id?: unknown }).document_id;
  }
  const given = [fromBody, query].filter((value) => value !== undefined);
  if (given.length !== 1)
    throw bad(
      'Gib die Beleg-ID genau einmal an: im Body {document_id} oder als ?document_id=…',
    );
  const value = given[0];
  if (typeof value !== 'string' || !isUUID(value))
    throw bad('document_id muss eine UUID sein.');
  return value;
}
