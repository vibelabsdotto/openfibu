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
import { CreateSkrDto, UpdateSkrDto } from './dto';
import { SkrService } from './skr.service';

@Controller('v1/skr')
export class SkrController {
  constructor(private readonly skr: SkrService) {}

  @Get()
  list(
    @Query('framework') framework?: string,
    @Query('archived') archived?: string,
    @Query('search') search?: string,
  ) {
    return this.skr.list({ framework, archived, search });
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateSkrDto) {
    return this.skr.create(dto);
  }

  @Get(':id/history')
  history(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.skr.history(id, { page, limit });
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.skr.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateSkrDto) {
    return this.skr.update(id, dto);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.skr.remove(id);
  }
}
