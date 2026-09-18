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
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { CreateInvoiceDto, UpdateInvoiceDto } from '../invoices/dto';
import { InvoicesService } from '../invoices/invoices.service';

/**
 * Angebote sind Rechnungen mit document_type='quote'
 * (CONTRACT §2/§4). Dieser Controller ist ein Alias, der den Typ erzwingt.
 */
@Controller('v1/quotes')
export class QuotesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  list(@Query('status') status?: string, @Query('archived') archived?: string) {
    return this.invoices.list({ status, type: 'quote', archived });
  }

  @Post()
  create(@Body() dto: CreateInvoiceDto, @Auth() auth: AuthContext) {
    return this.invoices.create(dto, auth.email, 'quote');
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
  delete(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.invoices.delete(id, auth.email);
  }

  @Post(':id/convert')
  @HttpCode(201)
  convert(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.invoices.convertToInvoice(id, auth.email);
  }
}
