import {
  BadRequestException,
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
import { BookingsService } from './bookings.service';
import type {
  CreateBookingDto,
  CreateBookingEntryDto,
  LinkDocumentDto,
  UpdateBookingDto,
} from './dto';

@Controller('v1/bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  list(
    @Query('type') type?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('coa') coa?: string,
    @Query('contact') contact?: string,
    @Query('currency') currency?: string,
    @Query('min') min?: string,
    @Query('max') max?: string,
    @Query('include_counter') include_counter?: string,
  ) {
    return this.bookings.list({
      type,
      from,
      to,
      coa,
      contact,
      currency,
      min,
      max,
      include_counter,
    });
  }

  /** Read-only Kontierungsvorschlag — VOR `:id`, damit kein Param. */
  @Get('suggest')
  suggest(@Query('bank_id') bank_id: string) {
    return this.bookings.suggest(bank_id);
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateBookingDto) {
    return this.bookings.create(dto);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.bookings.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateBookingDto) {
    return this.bookings.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@Param('id') id: string) {
    return this.bookings.remove(id);
  }

  @Post(':id/entries')
  @HttpCode(201)
  addEntry(@Param('id') id: string, @Body() dto: CreateBookingEntryDto) {
    return this.bookings.addEntry(id, dto);
  }

  @Post(':id/documents')
  @HttpCode(201)
  linkDocument(@Param('id') id: string, @Body() dto: LinkDocumentDto) {
    return this.bookings.linkDocument(id, dto.document_id);
  }

  @Delete(':id/documents')
  @HttpCode(200)
  unlinkDocument(
    @Param('id') id: string,
    @Body() body?: LinkDocumentDto,
    @Query('document_id') queryDocumentId?: string,
  ) {
    const documentId = body?.document_id ?? queryDocumentId;
    if (!documentId) throw new BadRequestException({ error: 'bad_request' });
    return this.bookings.unlinkDocument(id, documentId);
  }
}
