import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DocumentsService } from './documents.service';
import { CreateDocumentDto, UpdateDocumentDto } from './dto';

/** Upload-Ziel (Prod: Persistent Storage, CONTRACT §7). */
export const UPLOAD_DIR = process.env.UPLOAD_DIR ?? '/data/uploads';

function ensureUploadDir(): void {
  if (!existsSync(UPLOAD_DIR)) {
    mkdirSync(UPLOAD_DIR, { recursive: true });
  }
}

@Controller('v1/documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  list() {
    return this.documents.list();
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
    ensureUploadDir();
    const path = resolve(UPLOAD_DIR, randomUUID());
    await writeFile(path, file.buffer, { flag: 'wx', mode: 0o600 });
    try {
      return await this.documents.create(dto, {
        filename: file.originalname,
        path,
        bytes: file.buffer.length,
      });
    } catch (error) {
      await unlink(path);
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
    const { filename, bytes } = await this.documents.filePath(id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.attachment(filename);
    res.send(bytes);
  }

  @Post(':id/scan')
  scan(@Param('id') id: string) {
    return this.documents.scan(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateDocumentDto) {
    return this.documents.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@Param('id') id: string) {
    return this.documents.remove(id);
  }
}
