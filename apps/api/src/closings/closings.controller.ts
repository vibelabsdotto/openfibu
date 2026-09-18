import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ClosingDocumentIdDto,
  ClosingEventDto,
  ClosingIdDto,
  CreateClosingDto,
  ListClosingsDto,
} from './dto';
import { ClosingsAccessGuard } from './closings-access.guard';
import { ClosingsService } from './closings.service';
@Controller('v1/closings')
@UseGuards(ClosingsAccessGuard)
export class ClosingsController {
  constructor(private readonly service: ClosingsService) {}
  @Get() list(@Query() query: ListClosingsDto) {
    return this.service.list(query);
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
