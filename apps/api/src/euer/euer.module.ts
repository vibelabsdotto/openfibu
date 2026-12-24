import { Module } from '@nestjs/common';
import { EuerController } from './euer.controller';
import { LegalFormsModule } from '../legal-forms/legal-forms.module';
import { EuerService } from './euer.service';

@Module({
  imports: [LegalFormsModule],
  controllers: [EuerController],
  providers: [EuerService],
  exports: [EuerService],
})
export class EuerModule {}
