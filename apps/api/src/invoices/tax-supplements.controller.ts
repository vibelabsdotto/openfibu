import { Body, Controller, Get, Param, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import {
  CreateTaxSupplementDto,
  CreateTaxSupplementDraftDto,
  UpdateTaxSupplementDraftDto,
  FinalizeTaxSupplementDraftDto,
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
  // Static draft routes precede the archived supplement-ID route.
  @Get('drafts') drafts(@Param('id') id: string) {
    return this.supplements.listDrafts(id);
  }
  @Post('drafts') createDraft(
    @Param('id') id: string,
    @Body() dto: CreateTaxSupplementDraftDto,
    @Auth() auth: AuthContext,
  ) {
    assertTaxSupplementWrite(auth);
    return this.supplements.createDraft(id, dto);
  }
  @Get('draft-commands/:key') async draftCommand(
    @Param('id') id: string,
    @Param('key') key: string,
    @Res() res: Response,
  ): Promise<void> {
    res.json(await this.supplements.getDraftCommand(id, key));
  }
  @Get('drafts/:draftId') draft(
    @Param('id') id: string,
    @Param('draftId') draftId: string,
  ) {
    return this.supplements.getDraft(id, draftId);
  }
  @Put('drafts/:draftId') updateDraft(
    @Param('id') id: string,
    @Param('draftId') draftId: string,
    @Body() dto: UpdateTaxSupplementDraftDto,
    @Auth() auth: AuthContext,
  ) {
    assertTaxSupplementWrite(auth);
    return this.supplements.updateDraft(id, draftId, dto);
  }
  @Get('drafts/:draftId/check') checkDraft(
    @Param('id') id: string,
    @Param('draftId') draftId: string,
  ) {
    return this.supplements.checkDraft(id, draftId);
  }
  @Get('drafts/:draftId/preview') async previewDraft(
    @Param('id') id: string,
    @Param('draftId') draftId: string,
    @Res() res: Response,
  ): Promise<void> {
    const buffer = await this.supplements.previewDraft(id, draftId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="Rechnung-Ergaenzungsentwurf-${draftId}.pdf"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  }
  @Post('drafts/:draftId/finalize') finalizeDraft(
    @Param('id') id: string,
    @Param('draftId') draftId: string,
    @Body() dto: FinalizeTaxSupplementDraftDto,
    @Auth() auth: AuthContext,
  ) {
    assertTaxSupplementWrite(auth);
    return this.supplements.finalizeDraft(id, draftId, dto);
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
