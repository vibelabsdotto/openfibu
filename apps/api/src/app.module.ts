import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ArticlesModule } from './articles/articles.module';
import { AssetCategoriesModule } from './asset-categories/asset-categories.module';
import { AssetsModule } from './assets/assets.module';
import { AuthProviderToken } from './auth/auth.constants';
import { createAuth } from './auth/auth';
import { AuthGuard } from './auth/auth.guard';
import { AuthRateLimiter } from './common/security/auth-rate-limit';
import { AuthService } from './auth/auth.service';
import { BankAccountsModule } from './bank-accounts/bank-accounts.module';
import { BankingModule } from './banking/banking.module';
import { AppropriationsModule } from './appropriations/appropriations.module';
import { BilanzModule } from './bilanz/bilanz.module';
import { BookingsModule } from './bookings/bookings.module';
import { CategoriesModule } from './categories/categories.module';
import { ClosingsModule } from './closings/closings.module';
import { CompanyTaxModule } from './company-tax/company-tax.module';
import { ContactsModule } from './contacts/contacts.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { DatabaseModule } from './database/database.module';
import { DatabaseService } from './database/database.service';
import { DeadlinesModule } from './deadlines/deadlines.module';
import { DocumentsModule } from './documents/documents.module';
import { EBilanzModule } from './ebilanz/ebilanz.module';
import { EuerModule } from './euer/euer.module';
import { ExportModule } from './export/export.module';
import { FilingsModule } from './filings/filings.module';
import { HealthController } from './health/health.controller';
import { InvoicesModule } from './invoices/invoices.module';
import { LegalFormsModule } from './legal-forms/legal-forms.module';
import { MembersModule } from './members/members.module';
import { NonprofitModule } from './nonprofit/nonprofit.module';
import { NumberRangesModule } from './number-ranges/number-ranges.module';
import { OpenItemsModule } from './open-items/open-items.module';
import { PeriodsModule } from './periods/periods.module';
import { QuotesModule } from './quotes/quotes.module';
import { RemindersModule } from './reminders/reminders.module';
import { SkrModule } from './skr/skr.module';
import { StatsModule } from './stats/stats.module';
import { TokensController } from './tokens/tokens.controller';
import { McpApi } from './mcp/api';
import { McpController } from './mcp/mcp.controller';
import { McpRequests } from './mcp/requests';
import { UpdatesModule } from './updates/updates.module';
import { UsersModule } from './users/users.module';
import { UstvaModule } from './ustva/ustva.module';
import { ReadCacheInterceptor } from './common/read-cache.interceptor';
import { TenantInterceptor } from './common/tenant.interceptor';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 600 }]),
    DatabaseModule,
    ArticlesModule,
    AssetCategoriesModule,
    AssetsModule,
    BankAccountsModule,
    BankingModule,
    BilanzModule,
    BookingsModule,
    CategoriesModule,
    ClosingsModule,
    CompanyTaxModule,
    ContactsModule,
    DashboardModule,
    DeadlinesModule,
    DocumentsModule,
    EBilanzModule,
    EuerModule,
    ExportModule,
    FilingsModule,
    InvoicesModule,
    LegalFormsModule,
    AppropriationsModule,
    MembersModule,
    NonprofitModule,
    NumberRangesModule,
    OpenItemsModule,
    PeriodsModule,
    QuotesModule,
    RemindersModule,
    SkrModule,
    StatsModule,
    UpdatesModule,
    UsersModule,
    UstvaModule,
  ],
  controllers: [HealthController, TokensController, McpController],
  providers: [
    AuthService,
    // P2-01: In-Memory-Fail-Auth-Limiter, VOR dem DB-Lookup im AuthGuard.
    AuthRateLimiter,
    McpApi,
    McpRequests,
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
    // Mandantenkontext pro Request (P0-01) — läuft nach dem Guard.
    { provide: APP_INTERCEPTOR, useClass: TenantInterceptor },
    // Innerhalb des Mandantenkontexts: gleiche Lesezugriffe aus dem Speicher.
    { provide: APP_INTERCEPTOR, useClass: ReadCacheInterceptor },
  ],
})
export class AppModule {}
