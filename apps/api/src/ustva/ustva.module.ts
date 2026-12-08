import { Module } from '@nestjs/common';
import { UstvaController } from './ustva.controller';
import { UstvaService } from './ustva.service';
import { ZmController } from './zm.controller';

@Module({
  controllers: [UstvaController, ZmController],
  providers: [UstvaService],
  exports: [UstvaService],
})
export class UstvaModule {}
