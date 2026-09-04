import { Module } from '@nestjs/common';
import { BilanzController } from './bilanz.controller';
import { BilanzService } from './bilanz.service';

@Module({
  controllers: [BilanzController],
  providers: [BilanzService],
  exports: [BilanzService],
})
export class BilanzModule {}
