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
import type {
  CreateInvoiceDto,
  PaymentDto,
  SendInvoiceDto,
  UpdateInvoiceDto,
} from './dto';
import { InvoicesService } from './invoices.service';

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
  create(@Body() dto: CreateInvoiceDto) {
    return this.invoices.create(dto);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.invoices.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateInvoiceDto) {
    return this.invoices.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@Param('id') id: string) {
    return this.invoices.remove(id);
  }

  @Post(':id/finalize')
  finalize(@Param('id') id: string) {
    return this.invoices.finalize(id);
  }

  @Post(':id/payments')
  @HttpCode(201)
  addPayment(@Param('id') id: string, @Body() dto: PaymentDto) {
    return this.invoices.addPayment(id, dto);
  }

  @Get(':id/pdf')
  async pdf(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const { filename, buffer } = await this.invoices.getPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`,
    );
    res.send(buffer);
  }

  @Get(':id/xrechnung')
  @Header('Content-Type', 'application/xml')
  xrechnung(@Param('id') id: string) {
    return this.invoices.getXrechnung(id);
  }

  @Post(':id/send')
  send(@Param('id') id: string, @Body() dto: SendInvoiceDto) {
    return this.invoices.send(id, dto ?? {});
  }

  @Post(':id/convert')
  @HttpCode(201)
  convert(@Param('id') id: string) {
    return this.invoices.convertToInvoice(id);
  }
}
