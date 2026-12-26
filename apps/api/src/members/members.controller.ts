import {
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
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { reportCsv, reportPdf } from '../common/report-output';
import { FilingsAccessGuard } from '../filings/filings-access.guard';
import { YearQueryDto } from '../nonprofit/dto';
import { CommunityService } from './community.service';
import {
  CreateFeeRunDto,
  CreatePlanDto,
  FeeItemDto,
  FeePaymentDto,
  FeeRunInputDto,
  PlanOutputQueryDto,
  PlanQueryDto,
  ReasonDto,
  ResolvePlanDto,
  SavePlanDto,
} from './dto';
import { FeesService } from './fees.service';

/** Members, fees, Wirtschaftsplan. Read: everyone, write: owner. */
@Controller('v1')
@UseGuards(FilingsAccessGuard)
export class MembersController {
  constructor(
    private readonly fees: FeesService,
    private readonly community: CommunityService,
  ) {}

  @Get('members')
  members() {
    return this.fees.overview();
  }

  @Get('fee-runs')
  runs() {
    return this.fees.list();
  }

  @Get('fee-runs/preview')
  preview(@Query() dto: FeeRunInputDto) {
    return this.fees.preview(dto);
  }

  @Post('fee-runs')
  @HttpCode(201)
  createRun(@Body() dto: CreateFeeRunDto) {
    return this.fees.create(dto);
  }

  @Get('fee-runs/:id')
  run(@Param('id', ParseUUIDPipe) id: string) {
    return this.fees.get(id);
  }

  @Delete('fee-runs/:id')
  removeRun(@Param('id', ParseUUIDPipe) id: string) {
    return this.fees.remove(id);
  }

  @Put('fee-runs/:id/items/:itemId')
  updateItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: FeeItemDto,
  ) {
    return this.fees.updateItem(id, itemId, dto);
  }

  @Post('fee-runs/:id/post')
  @HttpCode(200)
  postRun(@Param('id', ParseUUIDPipe) id: string) {
    return this.fees.post(id);
  }

  @Post('fee-runs/:id/payments')
  @HttpCode(200)
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FeePaymentDto) {
    return this.fees.pay(id, dto);
  }

  @Post('fee-runs/:id/items/:itemId/undo-payment')
  @HttpCode(200)
  undoPayment(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: ReasonDto,
  ) {
    return this.fees.undoPayment(id, itemId, dto.reason);
  }

  /** Invoice of an owner who is charged with VAT, as PDF. */
  @Get('fee-runs/:id/items/:itemId/invoice')
  async invoice(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Res() res: Response,
  ) {
    const pdf = await reportPdf(await this.fees.invoice(id, itemId));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="rechnung-${itemId.slice(0, 8)}.pdf"`,
    );
    res.type('application/pdf').send(pdf);
  }

  @Post('fee-runs/:id/reverse')
  @HttpCode(200)
  reverse(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.fees.reverse(id, dto.reason);
  }

  @Get('community-plans')
  plans(@Query() query: PlanQueryDto) {
    return this.community.list(query);
  }

  @Get('community-plans/proposal')
  proposal(@Query() query: PlanQueryDto) {
    return this.community.proposal(query.kind ?? 'budget', query.year);
  }

  @Post('community-plans')
  @HttpCode(201)
  createPlan(@Body() dto: CreatePlanDto) {
    return this.community.save(dto);
  }

  @Get('community-plans/:id')
  async plan(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PlanOutputQueryDto,
    @Res() res: Response,
  ) {
    if (!query.format || query.format === 'json') {
      res.json(await this.community.get(id));
      return;
    }
    const report = await this.community.document(id, query.unit);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${report.title.replaceAll(' ', '-')}.${query.format}"`,
    );
    if (query.format === 'csv')
      res.type('text/csv; charset=utf-8').send(reportCsv(report));
    else res.type('application/pdf').send(await reportPdf(report));
  }

  @Put('community-plans/:id')
  updatePlan(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SavePlanDto) {
    return this.community.save(dto, id);
  }

  @Delete('community-plans/:id')
  removePlan(@Param('id', ParseUUIDPipe) id: string) {
    return this.community.remove(id);
  }

  @Post('community-plans/:id/resolve')
  @HttpCode(200)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolvePlanDto) {
    return this.community.resolve(id, dto.resolved_on);
  }

  @Post('community-plans/:id/void')
  @HttpCode(200)
  void(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.community.void(id, dto.reason);
  }

  @Get('public-business')
  publicBusiness(@Query() query: YearQueryDto) {
    return this.fees.publicBusiness(query.year);
  }
}
