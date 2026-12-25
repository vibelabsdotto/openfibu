import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
  BadRequestException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import {
  CreateInvoiceDto,
  PreviewInvoiceDto,
  FinalizeInvoiceDto,
  CorrectionDto,
  RefundDto,
  PaymentDto,
  PaymentMatchApplyDto,
  SendCorrectionDto,
  SendInvoiceDto,
  ServiceEventDto,
  UpdateInvoiceDto,
} from './dto';
import { InvoicesService } from './invoices.service';
import { assertTaxSupplementWrite } from './invoice-write-policy';

@Controller('v1/invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  list(
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('overdue') overdue?: string,
    @Query('archived') archived?: string,
  ) {
    return this.invoices.list({ status, type, overdue, archived });
  }

  /** Schreibfreie Prüfung: Bankeingänge gegen offene Rechnungen. */
  @Get('payment-matches')
  paymentMatches(
    @Query('bank_id') bankId?: string,
    @Query('bank-id') bankIdCli?: string,
  ) {
    return this.invoices.paymentMatches(bankId ?? bankIdCli);
  }

  /** Bucht genau einen eindeutigen Treffer über den Zahlungsvertrag. */
  @Post('payment-matches/apply')
  @HttpCode(200)
  applyPaymentMatch(
    @Body() dto: PaymentMatchApplyDto,
    @Auth() auth: AuthContext,
  ) {
    return this.invoices.applyPaymentMatch(dto.bank_id, auth.email, auth);
  }

  @Post()
  create(@Body() dto: CreateInvoiceDto, @Auth() auth: AuthContext) {
    return this.invoices.create(dto, auth.email);
  }

  @Post('preview')
  @HttpCode(200)
  async preview(
    @Body() dto: PreviewInvoiceDto,
    @Res() res: Response,
  ): Promise<void> {
    const buffer = await this.invoices.preview(dto);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'inline; filename="Rechnungsentwurf.pdf"',
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  @Get('attachments')
  listAttachments() {
    return this.invoices.listAttachments();
  }

  @Post('attachments')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  async uploadAttachment(
    @UploadedFile() file?: Express.Multer.File,
    @Body() body?: Record<string, unknown>,
  ) {
    if (!file) throw new BadRequestException({ error: 'file_required' });
    if (body && Object.keys(body).length)
      throw new BadRequestException({ error: 'file_only' });
    return this.invoices.uploadAttachment(file);
  }

  /**
   * Klärung eines ungewissen Zahlungsergebnisses. `null` bedeutet kein
   * bestätigter Abschluss; es wird niemals eine weitere Zahlung ausgelöst.
   * Statische Route vor `:id` registriert.
   */
  @Get('payment-commands/:key')
  @HttpCode(200)
  async paymentStatus(@Param('key') key: string, @Res() res: Response) {
    res.json(await this.invoices.paymentStatus(key));
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.invoices.get(id);
  }

  @Get(':id/attachments/:documentId/file')
  async attachmentFile(
    @Param('id') id: string,
    @Param('documentId') documentId: string,
    @Res() res: Response,
  ) {
    const file = await this.invoices.getAttachmentFile(id, documentId);
    res.setHeader('Content-Type', file.media_type);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.buffer);
  }

  @Put(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateInvoiceDto,
    @Auth() auth: AuthContext,
  ) {
    return this.invoices.update(id, dto, auth.email);
  }

  @Delete(':id')
  @HttpCode(200)
  delete(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.invoices.delete(id, auth.email);
  }

  @Post(':id/finalize')
  finalize(
    @Param('id') id: string,
    @Auth() auth: AuthContext,
    @Body() dto: FinalizeInvoiceDto,
  ) {
    if (dto?.pending_tax !== undefined || dto?.force === true)
      assertTaxSupplementWrite(auth);
    if (dto?.monthly_services !== undefined) assertTaxSupplementWrite(auth);
    return this.invoices.finalize(id, auth.email, dto ?? {}, auth);
  }

  @Post(':id/payments')
  @HttpCode(201)
  addPayment(
    @Param('id') id: string,
    @Body() dto: PaymentDto,
    @Auth() auth: AuthContext,
  ) {
    return this.invoices.addPayment(id, dto, auth.email, auth);
  }

  @Get(':id/service-ledger')
  serviceLedger(@Param('id') id: string) {
    return this.invoices.serviceLedger(id);
  }

  @Post(':id/service-events')
  serviceEvent(
    @Param('id') id: string,
    @Body() dto: ServiceEventDto,
    @Auth() auth: AuthContext,
  ) {
    assertTaxSupplementWrite(auth);
    return this.invoices.serviceEvent(id, dto, auth);
  }

  @Get(':id/pdf')
  async pdf(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const { filename, buffer } = await this.invoices.getPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }

  @Get(':id/zugferd')
  async zugferd(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const { filename, buffer } = await this.invoices.getZugferd(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }

  @Get(':id/zugferd-xml')
  @Header('Content-Type', 'application/xml')
  zugferdXml(@Param('id') id: string) {
    return this.invoices.getZugferdXml(id);
  }

  @Get(':id/xrechnung')
  @Header('Content-Type', 'application/xml')
  xrechnung(@Param('id') id: string) {
    return this.invoices.getXrechnung(id);
  }

  @Post(':id/correction')
  createCorrection(
    @Param('id') id: string,
    @Body() dto: CorrectionDto,
    @Auth() auth: AuthContext,
  ) {
    return this.invoices.createPaidCorrection(id, dto, auth.email);
  }

  @Post(':id/refunds')
  refund(
    @Param('id') id: string,
    @Body() dto: RefundDto,
    @Auth() auth: AuthContext,
  ) {
    return this.invoices.addRefund(id, dto, auth.email);
  }

  @Get(':id/refunds')
  refunds(@Param('id') id: string) {
    return this.invoices.getRefunds(id);
  }

  @Get(':id/correction')
  correction(@Param('id') id: string) {
    return this.invoices.getCorrection(id);
  }

  @Get(':id/correction/pdf')
  async correctionPdf(
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<void> {
    const correction = await this.invoices.getCorrectionFile(id, 'pdf');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Stornorechnung-${correction.number}.pdf"`,
    );
    res.send(correction.content);
  }

  @Get(':id/correction/xrechnung')
  @Header('Content-Type', 'application/xml')
  async correctionXml(@Param('id') id: string) {
    const { content } = await this.invoices.getCorrectionFile(id, 'xml');
    return content.toString('utf8');
  }

  @Post(':id/correction/send')
  @HttpCode(200)
  sendCorrection(
    @Param('id') id: string,
    @Body() dto: SendCorrectionDto,
    @Auth() auth: AuthContext,
  ) {
    return this.invoices.sendCorrection(id, dto, auth.email);
  }

  @Post(':id/send')
  async send(
    @Param('id') id: string,
    @Body() dto: SendInvoiceDto,
    @Auth() auth: AuthContext,
  ) {
    if (dto?.force === true || (await this.invoices.get(id)).pending_tax)
      assertTaxSupplementWrite(auth);
    return this.invoices.send(id, dto ?? {}, auth.email, auth);
  }

  @Post(':id/convert')
  @HttpCode(201)
  convert(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.invoices.convertToInvoice(id, auth.email);
  }
}
