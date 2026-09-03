import { Module } from '@nestjs/common';
import { InvoicesModule } from '../invoices/invoices.module';
import { QuotesController } from './quotes.controller';

@Module({
  imports: [InvoicesModule],
  controllers: [QuotesController],
})
export class QuotesModule {}
