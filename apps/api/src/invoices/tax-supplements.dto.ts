import {
  Equals,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
export class CreateTaxSupplementDto {
  @IsIn(['tax_number', 'vat_id']) kind!: 'tax_number' | 'vat_id';
  @IsString() @MaxLength(32) value!: string;
  @IsString() @MinLength(10) @MaxLength(2000) reason!: string;
  @Equals(true) number_assignment_confirmed!: true;
  @IsUUID() idempotency_key!: string;
}
export class SendTaxSupplementDto {
  @IsUUID() idempotency_key!: string;
  @IsOptional() @IsString() @MaxLength(254) to?: string;
}
