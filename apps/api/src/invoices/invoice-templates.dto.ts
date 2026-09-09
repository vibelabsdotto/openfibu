import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { InvoiceItemDto } from './dto';

export class TemplateFieldsDto {
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional() @IsUUID() contact_id?: string | null;
  @IsOptional() @IsObject() buyer_snapshot?: Record<string, string>;
  @IsOptional() @IsString() @MaxLength(10000) notes?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  items?: InvoiceItemDto[];
}
export class CreateInvoiceTemplateDto extends TemplateFieldsDto {
  @IsUUID() idempotency_key!: string;
  @IsString() @MaxLength(200) declare name: string;
}
export class UpdateInvoiceTemplateDto extends TemplateFieldsDto {
  @IsInt() @Min(1) expected_version!: number;
}
export class CreateTemplateDraftDto {
  @IsUUID() idempotency_key!: string;
  @IsInt() @Min(1) expected_version!: number;
  @IsString() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month!: string;
  @IsUUID() seller_contact_id!: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) issue_date!: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) delivery_date!: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) due_date!: string;
}
