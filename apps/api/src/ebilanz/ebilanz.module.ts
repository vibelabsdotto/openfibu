import { Module } from '@nestjs/common';
import { ClosingsModule } from '../closings/closings.module';
import { DatabaseModule } from '../database/database.module';
import { DocumentsModule } from '../documents/documents.module';
import { EBilanzController } from './ebilanz.controller';
import { EBilanzService } from './ebilanz.service';

@Module({
  imports: [DatabaseModule, ClosingsModule, DocumentsModule],
  controllers: [EBilanzController],
  providers: [EBilanzService],
})
export class EBilanzModule {}
