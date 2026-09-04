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
import { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DocumentsService } from './documents.service';
import { CreateDocumentDto, UpdateDocumentDto } from './dto';
import { analyzeUpload } from './invoice-format';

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
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          ensureUploadDir();
          cb(null, UPLOAD_DIR);
        },
        filename: (_req, file, cb) => {
          const safe = file.originalname.replace(/[^a-zA-Z0-9._-]+/g, '_');
          cb(null, `${randomUUID()}-${safe}`);
        },
      }),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  async create(
    @Body() dto: CreateDocumentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) return this.documents.create(dto);
    // Inhaltsprüfung (wirft 400 mit deutschem Grund) + Metadaten.
    const analysis = await analyzeUpload({
      filename: file.originalname,
      path: file.path,
    });
    return this.documents.create(
      dto,
      {
        filename: file.originalname,
        path: file.path,
        bytes: analysis.bytes,
      },
      {
        original_format: analysis.original_format,
        extracted_json: analysis.extracted,
        content_sha256: analysis.sha256,
      },
    );
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.documents.get(id);
  }

  /** Datei-Download mit Auth (globaler Guard greift auch hier). */
  @Get(':id/file')
  async download(@Param('id') id: string, @Res() res: Response) {
    const { path, filename } = await this.documents.filePath(id);
    res.download(resolve(path), filename);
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
