import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CreateReminderDto, UpdateReminderDto, SendReminderDto } from './dto';
import { RemindersService } from './reminders.service';

@Controller('v1/reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  list(
    @Query('due_within_days') dueWithinDays?: string,
    @Query('archived') archived?: string,
  ) {
    if (dueWithinDays !== undefined) {
      return this.reminders.duePreview(Number(dueWithinDays));
    }
    return this.reminders.list(archived === 'true');
  }

  @Post()
  create(@Body() dto: CreateReminderDto) {
    return this.reminders.create(dto);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.reminders.get(id);
  }

  @Post(':id/send')
  send(@Param('id') id: string, @Body() dto: SendReminderDto) {
    return this.reminders.send(id, dto);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateReminderDto) {
    return this.reminders.update(id, dto);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.reminders.remove(id);
  }
}
