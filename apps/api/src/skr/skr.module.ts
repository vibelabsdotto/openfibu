import { Module } from '@nestjs/common';
import { SkrController } from './skr.controller';
import { SkrService } from './skr.service';

@Module({
  controllers: [SkrController],
  providers: [SkrService],
  exports: [SkrService],
})
export class SkrModule {}
