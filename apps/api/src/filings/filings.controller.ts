import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CreateFilingDto,
  CreateFilingEventDto,
  FilingIdDto,
  ListFilingsDto,
} from './dto';
import { FilingsAccessGuard } from './filings-access.guard';
import { FilingsService } from './filings.service';

@Controller('v1/filings')
@UseGuards(FilingsAccessGuard)
export class FilingsController {
  constructor(private readonly filings: FilingsService) {}

  @Get()
  list(@Query() query: ListFilingsDto) {
    return this.filings.list(query);
  }

  @Get(':id')
  get(@Param() params: FilingIdDto) {
    return this.filings.get(params.id);
  }

  @Delete(':id')
  delete(@Param() params: FilingIdDto) {
    return this.filings.remove(params.id);
  }

  @Post()
  create(@Body() dto: CreateFilingDto) {
    return this.filings.create(dto);
  }

  @Post(':id/events')
  event(@Param() params: FilingIdDto, @Body() dto: CreateFilingEventDto) {
    return this.filings.addEvent(params.id, dto);
  }
}
