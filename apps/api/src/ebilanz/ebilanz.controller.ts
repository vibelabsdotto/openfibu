import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { EndsOnDto } from '../closings/dto';
import { ClosingsAccessGuard } from '../closings/closings-access.guard';
import {
  EBilanzClearDto,
  EBilanzClosingDto,
  EBilanzSendDto,
  EBilanzTransmissionDto,
  EBilanzYearDto,
} from './dto';
import { EBilanzService } from './ebilanz.service';

const perMinute = (limit: number) => ({ default: { ttl: 60_000, limit } });

@Controller('v1/closings')
@UseGuards(ClosingsAccessGuard)
export class EBilanzController {
  constructor(private readonly service: EBilanzService) {}

  @Get('years/:year/ebilanz/:report') year(
    @Param() params: EBilanzYearDto,
    @Query() query: EndsOnDto,
  ) {
    return this.service.year({ ...query, year: params.year }, params.report);
  }
  /** Official check without sending. */
  @Post('years/:year/ebilanz/:report/check')
  @HttpCode(200)
  @Throttle(perMinute(10))
  check(@Param() params: EBilanzYearDto, @Query() query: EndsOnDto) {
    return this.service.check({ ...query, year: params.year }, params.report);
  }
  /** Multipart: `certificate`, `pin`, `mode`, `confirm`. A person has to be
   * signed in; an API token cannot send, not even with every scope. */
  @Post(':id/ebilanz/:report/send')
  @HttpCode(200)
  @Throttle(perMinute(5))
  @UseInterceptors(
    FileInterceptor('certificate', {
      storage: memoryStorage(),
      limits: { fileSize: 64 * 1024, files: 1, fields: 4, fieldSize: 1024 },
    }),
  )
  async send(
    @Req() request: AuthenticatedRequest,
    @Param() params: EBilanzClosingDto,
    @Body() dto: EBilanzSendDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    try {
      this.person(request);
      if (!file?.buffer.length)
        throw new BadRequestException({
          error: 'ebilanz_certificate_missing',
          message: 'Bitte die Zertifikatsdatei (.pfx) auswählen.',
        });
      const real = dto.mode === 'real';
      if (real && dto.confirm !== 'send')
        throw new BadRequestException({
          error: 'ebilanz_confirmation_missing',
          message: 'Bitte die echte Übermittlung ausdrücklich bestätigen.',
        });
      return await this.service.send(params.id, params.report, {
        certificate: file.buffer,
        pin: dto.pin,
        real,
      });
    } finally {
      file?.buffer.fill(0);
    }
  }
  @Post('years/:year/ebilanz/transmissions/:id/not-arrived')
  @HttpCode(200)
  clear(
    @Req() request: AuthenticatedRequest,
    @Param() params: EBilanzTransmissionDto,
    @Query() query: EndsOnDto,
    @Body() dto: EBilanzClearDto,
  ) {
    this.person(request);
    return this.service.clear(
      { ...query, year: params.year },
      params.id,
      dto.reason,
    );
  }

  private person(request: AuthenticatedRequest) {
    if (request.auth?.via !== 'session')
      throw new ForbiddenException({
        error: 'session_required',
        message:
          'Senden geht nur im Browser, angemeldet als Inhaber des Unternehmens.',
      });
  }
}
