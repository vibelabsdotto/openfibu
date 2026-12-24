import { Module } from '@nestjs/common';
import { BilanzModule } from '../bilanz/bilanz.module';
import { BookingsModule } from '../bookings/bookings.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { AppropriationsController } from './appropriations.controller';
import { AppropriationsService } from './appropriations.service';

@Module({
  imports: [BilanzModule, BookingsModule, LegalFormsModule],
  controllers: [AppropriationsController],
  providers: [AppropriationsService],
  exports: [AppropriationsService],
})
export class AppropriationsModule {}
