import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type {
  CreateInvoiceDto,
  UpdateInvoiceDto,
} from '../invoices/dto';
import { InvoicesService } from '../invoices/invoices.service';

/**
 * Angebote sind Rechnungen mit document_type='quote'
 * (CONTRACT §2/§4). Dieser Controller ist ein Alias, der den Typ erzwingt.
 */
@Controller('v1/quotes')
export class QuotesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  list(@Query('status') status?: string) {
    return this.invoices.list({ status, type: 'quote' });
  }

  @Post()
  create(@Body() dto: CreateInvoiceDto) {
    return this.invoices.create(dto, 'quote');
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

  @Post(':id/convert')
  @HttpCode(201)
  convert(@Param('id') id: string) {
    return this.invoices.convertToInvoice(id);
  }
}
