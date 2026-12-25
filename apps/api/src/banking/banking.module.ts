import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BilanzModule } from '../bilanz/bilanz.module';
import { DocumentsModule } from '../documents/documents.module';
import { DatabaseModule } from '../database/database.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { BankingController } from './banking.controller';
import { BankingService } from './banking.service';
import { BankingStore } from './banking.store';
import { BANK_PROVIDERS, fintsProvider } from './banking.providers';
import { BankSyncService } from './banking.sync';
import type { BankingAdapter } from './banking.types';
import { vividProvider } from './vivid';

// Lazy load keeps a missing product ID from creating any bank client at boot.
const adapter: BankingAdapter = {
  create: async (options) =>
    (await import('./fints/index.js')).createFintsSession(options),
  validateEndpoint: async (url) =>
    (await import('./fints/index.js')).validateBankEndpoint(url),
};
@Module({
  imports: [DatabaseModule, DocumentsModule, InvoicesModule, BilanzModule],
  controllers: [BankingController],
  providers: [
    BankingService,
    BankingStore,
    BankSyncService,
    {
      provide: BANK_PROVIDERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [
        fintsProvider(config, adapter),
        vividProvider,
      ],
    },
  ],
})
export class BankingModule {}
