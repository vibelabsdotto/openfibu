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
import {
  CreateReminderDto,
  PreviewReminderDto,
  RemindInvoiceDto,
  UpdateReminderDto,
  SendReminderDto,
} from './dto';
import { RemindersService } from './reminders.service';

@Controller('v1/reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  list(
    @Query('due_within_days') dueWithinDays?: string,
    @Query('archived') archived?: string,
    @Query('invoice_id') invoiceId?: string,
  ) {
    if (dueWithinDays !== undefined) {
      return this.reminders.duePreview(Number(dueWithinDays));
    }
    return this.reminders.list(archived === 'true', invoiceId);
  }

  /** Read-only e-mail preview for an invoice and level. */
  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: PreviewReminderDto) {
    return this.reminders.preview(dto);
  }

  /** One step: create and send. Idempotent per idempotency_key. */
  @Post('send')
  @HttpCode(200)
  remind(@Body() dto: RemindInvoiceDto) {
    return this.reminders.remind(dto);
  }

  /** Mark as reminded without e-mail (e.g. by post), with its own date. */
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
