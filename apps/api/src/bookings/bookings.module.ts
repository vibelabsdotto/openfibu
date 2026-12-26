import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';
import { CentsController } from './cents.controller';
import { CentsService } from './cents.service';

@Module({
  imports: [DocumentsModule, LegalFormsModule],
  controllers: [CentsController, BookingsController],
  providers: [BookingsService, CentsService],
  exports: [BookingsService],
})
export class BookingsModule {}
