import { Module } from '@nestjs/common';
import { NumberRangesController } from './number-ranges.controller';
import { NumberRangesService } from './number-ranges.service';

@Module({
  controllers: [NumberRangesController],
  providers: [NumberRangesService],
  exports: [NumberRangesService],
})
export class NumberRangesModule {}
