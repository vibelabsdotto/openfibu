import { Module } from '@nestjs/common';
import { EuerController } from './euer.controller';
import { EuerService } from './euer.service';

@Module({
  controllers: [EuerController],
  providers: [EuerService],
  exports: [EuerService],
})
export class EuerModule {}
