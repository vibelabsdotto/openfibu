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
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import {
  CreateInvoiceDto,
  PreviewInvoiceDto,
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
  list(@Query('status') status?: string, @Query('archived') archived?: string) {
    return this.invoices.list({ status, type: 'quote', archived });
  }

  @Post()
  create(@Body() dto: CreateInvoiceDto, @Auth() auth: AuthContext) {
    return this.invoices.create(dto, auth.email, 'quote');
  }

  /** Live PDF of an unsaved quote (optionally merged onto a saved draft). Writes nothing. */
  @Post('preview')
  @HttpCode(200)
  async preview(
    @Body() dto: PreviewInvoiceDto,
    @Res() res: Response,
  ): Promise<void> {
    const buffer = await this.invoices.preview({
      ...dto,
      document_type: 'quote',
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'inline; filename="Angebotsentwurf.pdf"',
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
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
