import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { FilingsController } from './filings.controller';
import { FilingsService } from './filings.service';
import { FilingsAccessGuard } from './filings-access.guard';

@Module({
  imports: [DatabaseModule],
  controllers: [FilingsController],
  providers: [FilingsService, FilingsAccessGuard],
  exports: [FilingsService],
})
export class FilingsModule {}
