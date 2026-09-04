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
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { BookingsService } from './bookings.service';
import {
  CreateBookingDto,
  CreateBookingEntryDto,
  LinkDocumentDto,
  ReverseBookingDto,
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
  create(@Body() dto: CreateBookingDto, @Auth() auth: AuthContext) {
    return this.bookings.create(dto, auth.email);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.bookings.get(id);
  }

  @Put(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBookingDto,
    @Auth() auth: AuthContext,
  ) {
    return this.bookings.update(id, dto, auth.email);
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.bookings.remove(id, auth.email);
  }

  /** Entwurf festschreiben (draft → posted). */
  @Post(':id/post')
  @HttpCode(200)
  post(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.bookings.post(id, auth.email);
  }

  /** Storno per Gegenbuchung (nur posted, nur offene Periode). */
  @Post(':id/reverse')
  @HttpCode(201)
  reverse(
    @Param('id') id: string,
    @Body() dto: ReverseBookingDto,
    @Auth() auth: AuthContext,
  ) {
    return this.bookings.reverse(id, auth.email, dto.reason);
  }

  @Post(':id/entries')
  @HttpCode(201)
  addEntry(
    @Param('id') id: string,
    @Body() dto: CreateBookingEntryDto,
    @Auth() auth: AuthContext,
  ) {
    return this.bookings.addEntry(id, dto, auth.email);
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
