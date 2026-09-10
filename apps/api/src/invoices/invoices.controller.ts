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
} from '@nestjs/common';
import type { Response } from 'express';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import {
  CreateInvoiceDto,
  FinalizeInvoiceDto,
  CorrectionDto,
  RefundDto,
  PaymentDto,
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
  ) {
    return this.invoices.list({ status, type, overdue });
  }

  @Post()
  create(@Body() dto: CreateInvoiceDto, @Auth() auth: AuthContext) {
    return this.invoices.create(dto, auth.email);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.invoices.get(id);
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
  remove(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.invoices.remove(id, auth.email);
  }

  @Post(':id/finalize')
  finalize(
    @Param('id') id: string,
    @Auth() auth: AuthContext,
    @Body() dto: FinalizeInvoiceDto,
  ) {
    if (dto?.pending_tax !== undefined) assertTaxSupplementWrite(auth);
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
    const correction = await this.invoices.getCorrection(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Stornorechnung-${correction.number}.pdf"`,
    );
    res.send(Buffer.from(correction.finalized_pdf_b64, 'base64'));
  }

  @Get(':id/correction/xrechnung')
  @Header('Content-Type', 'application/xml')
  async correctionXml(@Param('id') id: string) {
    return (await this.invoices.getCorrection(id)).finalized_xml;
  }

  @Post(':id/send')
  async send(
    @Param('id') id: string,
    @Body() dto: SendInvoiceDto,
    @Auth() auth: AuthContext,
  ) {
    if ((await this.invoices.get(id)).pending_tax)
      assertTaxSupplementWrite(auth);
    return this.invoices.send(id, dto ?? {}, auth.email, auth);
  }

  @Post(':id/convert')
  @HttpCode(201)
  convert(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.invoices.convertToInvoice(id, auth.email);
  }
}
