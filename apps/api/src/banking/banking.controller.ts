import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { BankingService } from './banking.service';
import { BankSyncService } from './banking.sync';
import { BankingErrorFilter, BankingNoStore } from './banking.http';
import { BANK_SOURCE_MAX_BYTES } from '../documents/bank-source';

@Controller('v1/banking')
@UseFilters(BankingErrorFilter)
@UseInterceptors(BankingNoStore)
export class BankingController {
  constructor(
    private readonly banking: BankingService,
    private readonly sync: BankSyncService,
  ) {}
  @Get('status') status(@Req() r: AuthenticatedRequest) {
    return this.banking.status(r.auth!);
  }
  @Get('sync') syncState(@Req() r: AuthenticatedRequest) {
    return this.sync.view(r.auth!);
  }
  @Post('sync') @HttpCode(202) syncAll(
    @Req() r: AuthenticatedRequest,
    @Body() input: unknown,
  ) {
    return this.sync.start(r.auth!, input);
  }
  @Get('connections') connections(
    @Req() r: AuthenticatedRequest,
    @Query() q: Record<string, unknown>,
  ) {
    return this.banking.connections(r.auth!, q);
  }
  @Get('connections/:id') connection(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.connection(r.auth!, id);
  }
  @Post('connections') create(
    @Req() r: AuthenticatedRequest,
    @Body() input: unknown,
  ) {
    return this.banking.create(r.auth!, input);
  }
  @Patch('connections/:id') patch(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.banking.patch(r.auth!, id, input);
  }
  @Delete('connections/:id') disconnect(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.disconnect(r.auth!, id);
  }
  @Put('connections/:id/credentials') putCredentials(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.banking.putCredentials(r.auth!, id, input);
  }
  @Delete('connections/:id/credentials') deleteCredentials(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.deleteCredentials(r.auth!, id);
  }
  @Post('connections/:id/operations') @HttpCode(202) start(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.banking.start(r.auth!, id, input);
  }
  @Get('operations/:id') operation(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.getOperation(r.auth!, id);
  }
  @Post('operations/:id/continue') @HttpCode(200) continue(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.banking.continue(r.auth!, id, input);
  }
  @Post('operations/:id/cancel') @HttpCode(200) cancel(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.cancel(r.auth!, id);
  }
  @Put('connections/:id/accounts') accounts(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.banking.accounts(r.auth!, id, input);
  }
  @Post('imports/file')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: BANK_SOURCE_MAX_BYTES, files: 1 },
    }),
  )
  statementFile(
    @Req() r: AuthenticatedRequest,
    @UploadedFile() file?: Express.Multer.File,
    @Body('account_name') accountName?: unknown,
  ) {
    return this.banking.statementFile(r.auth!, file?.buffer, accountName);
  }
  @Get('imports') imports(
    @Req() r: AuthenticatedRequest,
    @Query() q: Record<string, unknown>,
  ) {
    return this.banking.imports(r.auth!, q);
  }
  @Get('imports/:id') import(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.import(r.auth!, id);
  }
  @Post('imports/:id/withdraw') @HttpCode(200) removeImport(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.removeImport(r.auth!, id);
  }
  @Post('imports/:id/discard') @HttpCode(200) discardImport(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.banking.discardImport(r.auth!, id, input);
  }
  @Post('bookings/:id/restore') @HttpCode(200) restoreBooking(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.banking.restoreBooking(r.auth!, id);
  }
  @Post('imports/:id/commit') @HttpCode(200) commit(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    return this.banking.commit(r.auth!, id, input);
  }
}
