import { Module } from '@nestjs/common';
import { BilanzModule } from '../bilanz/bilanz.module';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { UstvaModule } from '../ustva/ustva.module';
import { CompanyTaxController } from './company-tax.controller';
import { CompanyTaxService } from './company-tax.service';

@Module({
  imports: [BilanzModule, LegalFormsModule, UstvaModule],
  controllers: [CompanyTaxController],
  providers: [CompanyTaxService],
  exports: [CompanyTaxService],
})
export class CompanyTaxModule {}
