import { Module } from '@nestjs/common';
import { UstvaController } from './ustva.controller';
import { UstvaService } from './ustva.service';

@Module({
  controllers: [UstvaController],
  providers: [UstvaService],
  exports: [UstvaService],
})
export class UstvaModule {}
