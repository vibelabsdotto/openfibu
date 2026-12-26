import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  BookClosingDto,
  ClosingDocumentIdDto,
  ClosingEventDto,
  ClosingFileDto,
  ClosingIdDto,
  ClosingInputDto,
  ClosingItemDto,
  ClosingProposalDto,
  ClosingSubmissionDto,
  ClosingYearDto,
  ClosingYearFileDto,
  CreateClosingDto,
  EndsOnDto,
  ListClosingsDto,
} from './dto';
import { ClosingsAccessGuard } from './closings-access.guard';
import { ClosingsService } from './closings.service';
import { AnnualBookingsService } from './annual-bookings.service';
import type { FileContent } from './annual-files';
function send(response: Response, file: FileContent) {
  response.setHeader('Content-Type', file.type);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader(
    'Content-Disposition',
    `attachment; filename="${file.name}"`,
  );
  response.send(file.content);
}

@Controller('v1/closings')
@UseGuards(ClosingsAccessGuard)
export class ClosingsController {
  constructor(
    private readonly service: ClosingsService,
    private readonly bookings: AnnualBookingsService,
  ) {}
  @Get() list(@Query() query: ListClosingsDto) {
    return this.service.list(query);
  }
  // Before :id, so that "years" is never read as an id.
  @Get('years') currentYear() {
    return this.service.year(null);
  }
  @Get('years/:year') year(
    @Param() params: ClosingYearDto,
    @Query() query: EndsOnDto,
  ) {
    return this.service.year({ ...query, year: params.year });
  }
  @Put('years/:year/inputs') input(
    @Param() params: ClosingYearDto,
    @Query() query: EndsOnDto,
    @Body() dto: ClosingInputDto,
  ) {
    return this.service.saveInput({ ...query, year: params.year }, dto);
  }
  @Put('years/:year/items') item(
    @Param() params: ClosingYearDto,
    @Query() query: EndsOnDto,
    @Body() dto: ClosingItemDto,
  ) {
    return this.service.saveItem({ ...query, year: params.year }, dto);
  }
  /** Books all closing entries that are ready: vouchers, entries and the lock
   * of their months in one step. */
  @Post('years/:year/proposals') async bookAll(
    @Param() params: ClosingYearDto,
    @Query() query: EndsOnDto,
    @Body() dto: BookClosingDto,
  ) {
    const key = { ...query, year: params.year };
    const { booked, months } = await this.bookings.bookAll(
      key,
      dto.reason?.trim() ?? '',
      dto.expected,
    );
    return { ...(await this.service.year(key)), booked, locked_months: months };
  }
  /** Creates the draft of a proposed entry. It is posted like any other. */
  @Post('years/:year/proposals/:key') async book(
    @Param() params: ClosingProposalDto,
    @Query() query: EndsOnDto,
  ) {
    const key = { ...query, year: params.year };
    await this.bookings.draft(key, params.key);
    return this.service.year(key);
  }
  @Get('years/:year/files/:name') async yearFile(
    @Param() params: ClosingYearFileDto,
    @Query() query: EndsOnDto,
    @Res() response: Response,
  ) {
    send(
      response,
      await this.service.yearFile({ ...query, year: params.year }, params.name),
    );
  }
  @Get('submissions/:id/files/:name') async submissionFile(
    @Param() params: ClosingFileDto,
    @Res() response: Response,
  ) {
    send(response, await this.service.submissionFile(params.id, params.name));
  }
  @Get(':id') get(@Param() params: ClosingIdDto) {
    return this.service.get(params.id);
  }
  @Delete(':id') delete(@Param() params: ClosingIdDto) {
    return this.service.remove(params.id);
  }

  @Post() create(@Body() dto: CreateClosingDto) {
    return this.service.create(dto);
  }
  @Post(':id/events') event(
    @Param() params: ClosingIdDto,
    @Body() dto: ClosingEventDto,
  ) {
    return this.service.addEvent(params.id, dto);
  }
  @Post(':id/submissions') submit(
    @Param() params: ClosingIdDto,
    @Body() dto: ClosingSubmissionDto,
  ) {
    return this.service.submit(params.id, dto);
  }
  @Get(':id/files/:name') async file(
    @Param() params: ClosingFileDto,
    @Res() response: Response,
  ) {
    send(response, await this.service.file(params.id, params.name));
  }
  @Get(':id/documents/:documentId') async document(
    @Param() params: ClosingDocumentIdDto,
    @Res() response: Response,
  ) {
    const data = await this.service.document(params.id, params.documentId);
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('X-Content-SHA256', data.hash);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${params.documentId}"`,
    );
    response.send(data.content);
  }
}
