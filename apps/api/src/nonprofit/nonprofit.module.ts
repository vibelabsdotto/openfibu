import { Module } from '@nestjs/common';
import { BilanzModule } from '../bilanz/bilanz.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { NumberRangesModule } from '../number-ranges/number-ranges.module';
import { NonprofitController, SpheresController } from './nonprofit.controller';
import { ReceiptsService } from './receipts.service';
import { ReservesService } from './reserves.service';
import { SpheresService } from './spheres.service';

@Module({
  imports: [BilanzModule, LegalFormsModule, NumberRangesModule],
  controllers: [SpheresController, NonprofitController],
  providers: [SpheresService, ReservesService, ReceiptsService],
  exports: [SpheresService],
})
export class NonprofitModule {}
