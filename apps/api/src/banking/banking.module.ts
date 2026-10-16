import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { DatabaseModule } from '../database/database.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { BankingController } from './banking.controller';
import { BankingService } from './banking.service';
import { BankingStore } from './banking.store';
import { FINTS_ADAPTER, type BankingAdapter } from './banking.types';

// Lazy load keeps a missing product ID from creating any bank client at boot.
const adapter: BankingAdapter = {
  create: async (options) =>
    (await import('./fints/index.js')).createFintsSession(options),
  validateEndpoint: async (url) =>
    (await import('./fints/index.js')).validateBankEndpoint(url),
};
@Module({
  imports: [DatabaseModule, DocumentsModule, InvoicesModule],
  controllers: [BankingController],
  providers: [
    BankingService,
    BankingStore,
    { provide: FINTS_ADAPTER, useValue: adapter },
  ],
})
export class BankingModule {}
