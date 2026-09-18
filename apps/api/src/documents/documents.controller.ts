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
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import {
  putDocumentOriginal,
  deleteDocumentOriginal,
} from './document-storage';
import { DocumentsService } from './documents.service';
import { CreateDocumentDto, UpdateDocumentDto } from './dto';

/** Upload-Ziel (Prod: Persistent Storage, CONTRACT §7). */
export const UPLOAD_DIR = process.env.UPLOAD_DIR ?? '/data/uploads';

@Controller('v1/documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  list(@Query('archived') archived?: string) {
    return this.documents.list(undefined, archived === 'true');
  }

  /**
   * Upload (multipart, Feld `file`) ODER reines JSON-Meta.
   * P1-16/P1-05: Dateiinhalt wird geprüft (Magic-Byte-Whitelist, 400 bei
   * Ablehnung), Format/sha256/BT-Felder extrahiert und mitgespeichert.
   * Antwort 201 mit `number` aus dem Nummernkreis `receipt`
   * (manuell uebersteuerbar via Feld `number`).
   */
  @Post()
  @HttpCode(201)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  async create(
    @Body() dto: CreateDocumentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) return this.documents.create(dto);
    // ValidationPipe has already accepted the metadata. Rejected multipart
    // payloads never reach disk; failures below remove only this new UUID file.
    const path = await putDocumentOriginal(file.buffer);
    try {
      return await this.documents.create(dto, {
        filename: file.originalname,
        path,
        bytes: file.buffer.length,
      });
    } catch (error) {
      await deleteDocumentOriginal(path);
      throw error;
    }
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.documents.get(id);
  }

  /** Datei-Download mit Auth (globaler Guard greift auch hier). */
  @Get(':id/file')
  async download(@Param('id') id: string, @Res() res: Response) {
    const { filename, bytes, media_type } = await this.documents.filePath(id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.attachment(filename);
    if (media_type) res.type(media_type);
    res.send(bytes);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateDocumentDto) {
    return this.documents.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  delete(@Param('id') id: string) {
    return this.documents.delete(id);
  }
}
