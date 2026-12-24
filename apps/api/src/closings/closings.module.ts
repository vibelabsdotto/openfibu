import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { AnnualService } from './annual.service';
import { ClosingsController } from './closings.controller';
import { ClosingsService } from './closings.service';
import { ClosingsAccessGuard } from './closings-access.guard';
@Module({
  imports: [DatabaseModule, LegalFormsModule],
  controllers: [ClosingsController],
  providers: [ClosingsService, AnnualService, ClosingsAccessGuard],
  exports: [ClosingsService],
})
export class ClosingsModule {}
