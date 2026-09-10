import { Type } from 'class-transformer';
import { Allow, ValidateIf, ValidateNested } from 'class-validator';
import { InvoiceItemDto } from './dto';
import type {
  PaymentTerms,
  TemplatePeriod,
} from './required-fields/payment-terms';
export class TemplateItemDto extends InvoiceItemDto {
  @Allow() service_period?: TemplatePeriod;
}
export class TemplateFieldsDto {
  @Allow() name?: string;
  @Allow() contact_id?: string | null;
  @Allow() buyer_snapshot?: Record<string, string>;
  @Allow() notes?: string;
  @Allow() payment_terms?: PaymentTerms;
  @Allow()
  @ValidateIf(
    (_o, value) =>
      Array.isArray(value) &&
      value.every((v) => v && typeof v === 'object' && !Array.isArray(v)),
  )
  @ValidateNested({ each: true })
  @Type(() => TemplateItemDto)
  items?: TemplateItemDto[];
}
export class CreateInvoiceTemplateDto extends TemplateFieldsDto {
  @Allow() idempotency_key!: string;
  @Allow() declare name: string;
}
export class UpdateInvoiceTemplateDto extends TemplateFieldsDto {
  @Allow() expected_version!: number;
}
export class CreateTemplateDraftDto {
  @Allow() idempotency_key!: string;
  @Allow() expected_version!: number;
  @Allow() month!: string;
  @Allow() seller_contact_id!: string;
  @Allow() issue_date!: string;
  @Allow() delivery_date?: string;
  @Allow() due_date?: string;
  @Allow() payment_terms?: PaymentTerms;
  @Allow() service_periods?: {
    service_period_start: string;
    service_period_end: string;
  }[];
}
