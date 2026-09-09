import { Module } from '@nestjs/common';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';
import { TaxSupplementsService } from './tax-supplements.service';
import { TaxSupplementsController } from './tax-supplements.controller';

@Module({
  controllers: [InvoicesController, TaxSupplementsController],
  providers: [InvoicesService, TaxSupplementsService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
