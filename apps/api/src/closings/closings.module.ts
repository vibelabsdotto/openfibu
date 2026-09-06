import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { ClosingsController } from './closings.controller';
import { ClosingsService } from './closings.service';
import { ClosingsAccessGuard } from './closings-access.guard';
@Module({
  imports: [DatabaseModule],
  controllers: [ClosingsController],
  providers: [ClosingsService, ClosingsAccessGuard],
  exports: [ClosingsService],
})
export class ClosingsModule {}
