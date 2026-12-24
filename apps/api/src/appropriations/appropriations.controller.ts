import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { FilingsAccessGuard } from '../filings/filings-access.guard';
import { AppropriationsService } from './appropriations.service';
import {
  AppropriationPreviewDto,
  CapitalAccountsQueryDto,
  CreateAppropriationDto,
  ReverseAppropriationDto,
  StatementsQueryDto,
  YearQueryDto,
} from './dto';

/** Annual accounts by legal form and the use of the result. Amounts in the
 * answers are minor units, in the requests EUR. Read: everyone, write: owner. */
@Controller('v1')
@UseGuards(FilingsAccessGuard)
export class AppropriationsController {
  constructor(private readonly service: AppropriationsService) {}

  @Get('reports/statements')
  statements(@Query() query: StatementsQueryDto) {
    return this.service.statements(query.year, {
      full: query.layout === 'full',
      includeDrafts: query.include_drafts === 'true',
    });
  }

  @Get('reports/capital-accounts')
  capitalAccounts(
    @Query() query: CapitalAccountsQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const drafts = query.include_drafts === 'true';
    if (query.format === 'csv') {
      res.type('text/csv; charset=utf-8');
      return this.service.capitalAccountsCsv(query.year, drafts);
    }
    return this.service.capitalAccounts(query.year, drafts);
  }

  @Get('appropriations')
  list(@Query() query: YearQueryDto) {
    return this.service.list(query.year);
  }

  @Get('appropriations/:id')
  record(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.record(id);
  }

  /** Writes nothing. Its fingerprint is needed to book. The filings guard
   * asks for write access, because the figures belong to the owner's plan. */
  @Post('appropriations/preview')
  @HttpCode(200)
  preview(@Body() dto: AppropriationPreviewDto) {
    return this.service.preview(dto);
  }

  @Post('appropriations')
  @HttpCode(201)
  create(@Body() dto: CreateAppropriationDto) {
    return this.service.create(dto);
  }

  @Post('appropriations/:id/reverse')
  @HttpCode(200)
  reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReverseAppropriationDto,
  ) {
    return this.service.reverse(id, dto.reason);
  }
}
