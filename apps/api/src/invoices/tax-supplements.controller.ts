import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import {
  CreateTaxSupplementDto,
  SendTaxSupplementDto,
} from './tax-supplements.dto';
import { TaxSupplementsService } from './tax-supplements.service';
import { assertTaxSupplementWrite } from './invoice-write-policy';
@Controller('v1/invoices/:id/tax-supplements')
export class TaxSupplementsController {
  constructor(private readonly supplements: TaxSupplementsService) {}
  @Get() list(@Param('id') id: string) {
    return this.supplements.list(id);
  }
  @Post() create(
    @Param('id') id: string,
    @Body() dto: CreateTaxSupplementDto,
    @Auth() auth: AuthContext,
  ) {
    assertTaxSupplementWrite(auth);
    return this.supplements.create(id, dto);
  }
  @Get(':supplementId') get(
    @Param('id') id: string,
    @Param('supplementId') supplementId: string,
  ) {
    return this.supplements.get(id, supplementId);
  }
  @Get(':supplementId/pdf') async pdf(
    @Param('id') id: string,
    @Param('supplementId') supplementId: string,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, filename, sha256 } = await this.supplements.getPdf(
      id,
      supplementId,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-SHA256', sha256);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }
  @Post(':supplementId/send') send(
    @Param('id') id: string,
    @Param('supplementId') supplementId: string,
    @Body() dto: SendTaxSupplementDto,
    @Auth() auth: AuthContext,
  ) {
    assertTaxSupplementWrite(auth);
    return this.supplements.send(id, supplementId, dto);
  }
}
