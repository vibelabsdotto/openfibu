import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthProviderToken } from './auth/auth.constants';
import { createAuth } from './auth/auth';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { DatabaseModule } from './database/database.module';
import { DatabaseService } from './database/database.service';
import { HealthController } from './health/health.controller';
import { TokensController } from './tokens/tokens.controller';

// TODO (domain slices): import BookingsModule once
//   src/bookings/bookings.module.ts exists on disk.
// TODO (domain slices): import DocumentsModule once
//   src/documents/documents.module.ts exists on disk.
// TODO (domain slices): import BankAccountsModule once
//   src/bank-accounts/bank-accounts.module.ts exists on disk.
// TODO (domain slices): import SkrModule once src/skr/skr.module.ts exists.
// TODO (domain slices): import ContactsModule once
//   src/contacts/contacts.module.ts exists on disk.
// TODO (domain slices): import CategoriesModule once
//   src/categories/categories.module.ts exists on disk.
// TODO (domain slices): import ArticlesModule once
//   src/articles/articles.module.ts exists on disk.
// TODO (domain slices): import NumberRangesModule once
//   src/number-ranges/number-ranges.module.ts exists on disk.
// TODO (domain slices): import InvoicesModule (+ quotes via document_type)
//   once src/invoices/invoices.module.ts exists on disk.
// TODO (domain slices): import OpenItemsModule once
//   src/open-items/open-items.module.ts exists on disk.
// TODO (domain slices): import RemindersModule once
//   src/reminders/reminders.module.ts exists on disk.
// TODO (domain slices): import AssetsModule once
//   src/assets/assets.module.ts exists on disk.
// TODO (domain slices): import WorktimeModule once
//   src/worktime/worktime.module.ts exists on disk.
// TODO (domain slices): import TripsModule once src/trips/trips.module.ts exists.
// TODO (domain slices): import DashboardModule once
//   src/dashboard/dashboard.module.ts exists on disk.
// TODO (domain slices): import EuerModule once src/euer/euer.module.ts exists.
// TODO (domain slices): import ImportModule once
//   src/import/import.module.ts exists on disk.
// TODO (domain slices): import ExportModule once
//   src/export/export.module.ts exists on disk.
// TODO (domain slices): import StatsModule once src/stats/stats.module.ts exists.

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    DatabaseModule,
  ],
  controllers: [HealthController, TokensController],
  providers: [
    AuthService,
    {
      provide: AuthProviderToken,
      useFactory: (database: DatabaseService, config: ConfigService) =>
        createAuth(database.db, config),
      inject: [DatabaseService, ConfigService],
    },
    // Global guard-by-default (CONTRACT §3): every route requires a session
    // cookie or API token unless marked @Public().
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
