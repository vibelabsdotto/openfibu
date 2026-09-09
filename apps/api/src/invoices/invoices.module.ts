import { Module } from '@nestjs/common';
import { InvoiceTemplatesController } from './invoice-templates.controller';
import { InvoiceTemplatesService } from './invoice-templates.service';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';
import { TaxSupplementsService } from './tax-supplements.service';
import { TaxSupplementsController } from './tax-supplements.controller';

@Module({
  controllers: [
    InvoicesController,
    TaxSupplementsController,
    InvoiceTemplatesController,
  ],
  providers: [InvoicesService, TaxSupplementsService, InvoiceTemplatesService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
