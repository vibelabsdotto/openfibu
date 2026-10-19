import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  Min,
} from 'class-validator';
import { INVOICE_COPY_LIMIT } from '../emails/email-policy';
export const TAX_SUPPLEMENT_BATCH_LIMIT = 50;
export class CreateTaxSupplementDto {
  @IsIn(['tax_number', 'vat_id']) kind!: 'tax_number' | 'vat_id';
  @IsString() @MaxLength(32) value!: string;
  @IsString() @MinLength(10) @MaxLength(2000) reason!: string;
  @Equals(true) number_assignment_confirmed!: true;
  @IsUUID() idempotency_key!: string;
}
export class CreateTaxSupplementDraftDto {
  @IsIn(['tax_number', 'vat_id']) kind!: 'tax_number' | 'vat_id';
  @IsString() @MaxLength(32) value!: string;
  @IsString() @MinLength(10) @MaxLength(2000) reason!: string;
  @IsBoolean() number_assignment_confirmed!: boolean;
  @IsUUID() idempotency_key!: string;
}
export class UpdateTaxSupplementDraftDto extends CreateTaxSupplementDraftDto {
  @IsInt() @Min(1) expected_version!: number;
}
export class FinalizeTaxSupplementDraftDto {
  @IsInt() @Min(1) expected_version!: number;
  @IsUUID() idempotency_key!: string;
  @Equals(true) finalization_confirmed!: true;
}
/** One confirmation for several invoices; each invoice still runs draft, check and finalize. */
export class BatchFinalizeTaxSupplementsDto {
  @IsUUID() idempotency_key!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TAX_SUPPLEMENT_BATCH_LIMIT)
  @IsUUID('all', { each: true })
  invoice_ids!: string[];
  @IsIn(['tax_number', 'vat_id']) kind!: 'tax_number' | 'vat_id';
  @IsString() @MaxLength(32) value!: string;
  @IsString() @MinLength(10) @MaxLength(2000) reason!: string;
  @Equals(true) number_assignment_confirmed!: true;
}
/** Sends each archived supplement through the ordinary send path to the buyer address. */
export class BatchSendTaxSupplementsDto {
  @IsUUID() idempotency_key!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TAX_SUPPLEMENT_BATCH_LIMIT)
  @IsUUID('all', { each: true })
  invoice_ids!: string[];
}
export class SendTaxSupplementDto {
  @IsUUID() idempotency_key!: string;
  @IsOptional() @IsString() @MaxLength(254) to?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(INVOICE_COPY_LIMIT)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  cc?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(INVOICE_COPY_LIMIT)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  bcc?: string[];
}
