import { Module } from '@nestjs/common';
import { CompanyTaxModule } from '../company-tax/company-tax.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { DeadlinesController } from './deadlines.controller';
import { DeadlinesService } from './deadlines.service';

@Module({
  imports: [CompanyTaxModule, LegalFormsModule],
  controllers: [DeadlinesController],
  providers: [DeadlinesService],
  exports: [DeadlinesService],
})
export class DeadlinesModule {}
