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
import {
  AssignSpheresDto,
  CreateReserveDto,
  IssueReceiptDto,
  ReceiptListQueryDto,
  ReleaseReserveDto,
  SaveReceiptDto,
  SphereBookingsQueryDto,
  VoidReceiptDto,
  YearQueryDto,
} from './dto';
import { ReceiptsService } from './receipts.service';
import { ReservesService } from './reserves.service';
import { SPHERES } from './rules';
import { SpheresService } from './spheres.service';

/** Assigning a sphere is part of booking: same access as bookings. */
@Controller('v1/spheres')
export class SpheresController {
  constructor(private readonly service: SpheresService) {}

  @Get()
  spheres() {
    return { data: SPHERES };
  }

  @Get('bookings')
  bookings(@Query() query: SphereBookingsQueryDto) {
    return this.service.bookings(query);
  }

  @Get('bookings/:id')
  booking(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.booking(id);
  }

  @Put('bookings')
  assign(@Body() dto: AssignSpheresDto) {
    return this.service.assign(dto);
  }

  @Get('report')
  async report(@Query() query: YearQueryDto, @Res() res: Response) {
    if (!query.format || query.format === 'json') {
      res.json(await this.service.report(query.year));
      return;
    }
    const report = await this.service.reportDocument(query.year);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${report.title.replaceAll(' ', '-')}.${query.format}"`,
    );
    if (query.format === 'csv')
      res.type('text/csv; charset=utf-8').send(reportCsv(report));
    else res.type('application/pdf').send(await reportPdf(report));
  }
}

/** Reserves and receipts. Read: everyone, write: owner. */
@Controller('v1')
@UseGuards(FilingsAccessGuard)
export class NonprofitController {
  constructor(
    private readonly reserves: ReservesService,
    private readonly receipts: ReceiptsService,
  ) {}

  @Get('charitable-reserves')
  overview(@Query() query: YearQueryDto) {
    return this.reserves.overview(query.year);
  }

  @Post('charitable-reserves')
  @HttpCode(201)
  createReserve(@Body() dto: CreateReserveDto) {
    return this.reserves.create(dto);
  }

  @Post('charitable-reserves/:id/release')
  @HttpCode(201)
  release(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReleaseReserveDto,
  ) {
    return this.reserves.release(id, dto);
  }

  @Delete('charitable-reserves/:id')
  removeReserve(@Param('id', ParseUUIDPipe) id: string) {
    return this.reserves.remove(id);
  }

  @Get('donation-receipts/options')
  options() {
    return this.receipts.options();
  }

  @Get('donation-receipts/candidates')
  candidates(@Query() query: YearQueryDto) {
    return this.receipts.candidates(query.year ?? new Date().getFullYear());
  }

  @Get('donation-receipts')
  list(@Query() query: ReceiptListQueryDto) {
    return this.receipts.list(query);
  }

  @Post('donation-receipts')
  @HttpCode(201)
  createReceipt(@Body() dto: SaveReceiptDto) {
    return this.receipts.save(dto);
  }

  @Get('donation-receipts/:id')
  receipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.receipts.get(id);
  }

  @Put('donation-receipts/:id')
  updateReceipt(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveReceiptDto,
  ) {
    return this.receipts.save(dto, id);
  }

  @Delete('donation-receipts/:id')
  removeReceipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.receipts.remove(id);
  }

  @Post('donation-receipts/:id/issue')
  @HttpCode(200)
  issue(@Param('id', ParseUUIDPipe) id: string, @Body() dto: IssueReceiptDto) {
    return this.receipts.issue(id, dto);
  }

  @Post('donation-receipts/:id/void')
  @HttpCode(200)
  void(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidReceiptDto) {
    return this.receipts.void(id, dto.reason);
  }

  @Get('donation-receipts/:id/pdf')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { filename, bytes } = await this.receipts.pdf(id);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.type('application/pdf').send(bytes);
  }
}
