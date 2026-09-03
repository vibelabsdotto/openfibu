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
} from '@nestjs/common';
import type { CreateNumberRangeDto, UpdateNumberRangeDto } from './dto';
import { NumberRangesService } from './number-ranges.service';

@Controller('v1/number-ranges')
export class NumberRangesController {
  constructor(private readonly ranges: NumberRangesService) {}

  @Get()
  list() {
    return this.ranges.list();
  }

  /** Peek ohne Verbrauch — steht VOR `:id`, damit `next` kein Param ist. */
  @Get('next')
  peek(@Query('kind') kind: string) {
    return this.ranges.peek(kind);
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateNumberRangeDto) {
    return this.ranges.create(dto);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.ranges.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateNumberRangeDto) {
    return this.ranges.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@Param('id') id: string) {
    return this.ranges.remove(id);
  }
}
