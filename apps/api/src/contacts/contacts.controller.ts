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
  Res,
  UploadedFile,
  UseInterceptors,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { ContactsService } from './contacts.service';
import { LOGO_UPLOAD_MAX_BYTES } from './logo-fit';
import { CreateContactDto, UpdateContactDto } from './dto';

@Controller('v1/contacts')
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @Get()
  list(
    @Query('type') type?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('archived') archived?: string,
  ) {
    return this.contacts.list({ type, search, page, limit, archived });
  }

  /** 201 for a new contact, 200 for a replay of the same idempotency_key. */
  @Post()
  async create(
    @Body() dto: CreateContactDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const contact = await this.contacts.create(dto);
    res.status(contact.replayed ? 200 : 201);
    return contact;
  }

  @Post(':id/logo')
  @HttpCode(201)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      // Busboy emits its size-limit error at equality. Larger PNGs are scaled
      // down (logo-fit.ts); validateInvoiceLogo still rejects stored bytes > 2 MB.
      limits: { fileSize: LOGO_UPLOAD_MAX_BYTES + 1, files: 1 },
    }),
  )
  uploadLogo(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.contacts.uploadLogo(id, file);
  }

  @Get(':id/logo')
  async logo(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ) {
    const { bytes, mime } = await this.contacts.logo(id);
    res.setHeader('Content-Type', mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(bytes);
  }

  @Get(':id/history')
  history(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.contacts.history(id, { page, limit });
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.contacts.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateContactDto) {
    return this.contacts.update(id, dto);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.contacts.remove(id);
  }
}
