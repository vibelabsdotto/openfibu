import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { FilingsAccessGuard } from '../filings/filings-access.guard';
import { DeadlinesService } from './deadlines.service';
import { DeadlineDoneDto, DeadlineQueryDto } from './dto';

/** Statutory dates from the company profile. Read: everyone, tick: owner. */
@Controller('v1/deadlines')
@UseGuards(FilingsAccessGuard)
export class DeadlinesController {
  constructor(private readonly service: DeadlinesService) {}

  @Get()
  list(@Query() query: DeadlineQueryDto) {
    return this.service.list(query);
  }

  @Put('done')
  done(@Body() dto: DeadlineDoneDto) {
    return this.service.setDone(dto);
  }
}
