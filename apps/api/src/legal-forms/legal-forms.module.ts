import { Module } from '@nestjs/common';
import { ContactsModule } from '../contacts/contacts.module';
import { CompanySetupService } from './company-setup.service';
import { LegalFormsController } from './legal-forms.controller';
import { LegalFormsService } from './legal-forms.service';

@Module({
  imports: [ContactsModule],
  controllers: [LegalFormsController],
  providers: [LegalFormsService, CompanySetupService],
  exports: [LegalFormsService],
})
export class LegalFormsModule {}
