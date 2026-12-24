import { Module } from '@nestjs/common';
import { BilanzModule } from '../bilanz/bilanz.module';
import { BookingsModule } from '../bookings/bookings.module';
import { DocumentsModule } from '../documents/documents.module';
import { EuerModule } from '../euer/euer.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { NonprofitModule } from '../nonprofit/nonprofit.module';
import { CommunityService } from './community.service';
import { FeesService } from './fees.service';
import { MembersController } from './members.controller';

@Module({
  imports: [
    BilanzModule,
    BookingsModule,
    DocumentsModule,
    EuerModule,
    LegalFormsModule,
    NonprofitModule,
  ],
  controllers: [MembersController],
  providers: [FeesService, CommunityService],
})
export class MembersModule {}
