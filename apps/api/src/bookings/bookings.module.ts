import { Module } from '@nestjs/common';
import { BookingsController } from './bookings.controller';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { BookingsService } from './bookings.service';

@Module({
  imports: [LegalFormsModule],
  controllers: [BookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
