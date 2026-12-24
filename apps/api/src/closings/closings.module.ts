import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { DatabaseModule } from '../database/database.module';
import { DocumentsModule } from '../documents/documents.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { SkrModule } from '../skr/skr.module';
import { AnnualBookingsService } from './annual-bookings.service';
import { AnnualService } from './annual.service';
import { ClosingsController } from './closings.controller';
import { ClosingsService } from './closings.service';
import { ClosingsAccessGuard } from './closings-access.guard';
@Module({
  imports: [
    DatabaseModule,
    LegalFormsModule,
    BookingsModule,
    DocumentsModule,
    SkrModule,
  ],
  controllers: [ClosingsController],
  providers: [
    ClosingsService,
    AnnualService,
    AnnualBookingsService,
    ClosingsAccessGuard,
  ],
  exports: [ClosingsService, AnnualService],
})
export class ClosingsModule {}
