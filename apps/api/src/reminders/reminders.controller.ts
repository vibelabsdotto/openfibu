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
import type { CreateReminderDto, UpdateReminderDto } from './dto';
import { RemindersService } from './reminders.service';

@Controller('v1/reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  list(@Query('due_within_days') dueWithinDays?: string) {
    if (dueWithinDays !== undefined) {
      return this.reminders.duePreview(Number(dueWithinDays));
    }
    return this.reminders.list();
  }

  @Post()
  create(@Body() dto: CreateReminderDto) {
    return this.reminders.create(dto);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.reminders.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateReminderDto) {
    return this.reminders.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@Param('id') id: string) {
    return this.reminders.remove(id);
  }
}
