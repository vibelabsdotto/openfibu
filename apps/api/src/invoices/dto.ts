import { Type } from 'class-transformer';
import {
  Allow,
  IsArray,
  IsBoolean,
  Equals,
  ArrayMaxSize,
  MaxLength,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { INVOICE_COPY_LIMIT } from '../emails/email-policy';

/** Raw required-field values are checked by the staged domain validator. */
export class InvoiceItemDto {
  @Allow() id?: string;
  @Allow() article_id?: string | null;
  @Allow() name?: string | null;
  @Allow() discount?: import('./document-settings').Discount | null;
  @Allow() description?: string;
  @Allow() quantity?: string | number | null;
  @Allow() unit?: string;
  @Allow() net_price?: number | null;
  @Allow() net_price_eur?: string | number | null;
  @Allow() tax_rate?: string | number | null;
  @Allow() service_period_start?: string | null;
  @Allow() service_period_end?: string | null;
  @Allow() tax_exemption_reason?: string;
}
export class InvoiceDraftFieldsDto {
  @Allow() document_ids?: string[];
  @Allow() document_settings?:
    import('./document-settings').DocumentSettings | null;
  @Allow() recipient?: import('./document-settings').Recipient | null;
  @IsOptional() @IsIn(['invoice', 'quote']) document_type?: string;
  @Allow() contact_id?: string | null;
  @Allow() seller_contact_id?: string | null;
  @Allow()
  payment_terms?:
    import('./required-fields/validation').DraftPaymentTerms | null;
  @Allow() seller_snapshot?: Record<string, unknown>;
  @Allow() buyer_snapshot?: Record<string, unknown>;
  @Allow() issue_date?: string | null;
  @Allow() due_date?: string | null;
  @Allow() valid_until?: string | null;
  @Allow() delivery_date?: string | null;
  @Allow() service_period_start?: string | null;
  @Allow() service_period_end?: string | null;
  @Allow() buyer_reference?: string;
  @Allow() notes?: string;
  @Allow()
  @ValidateIf(
    (_o, value) =>
      Array.isArray(value) &&
      value.every((v) => v && typeof v === 'object' && !Array.isArray(v)),
  )
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  items?: InvoiceItemDto[];
}
export class CreateInvoiceDto extends InvoiceDraftFieldsDto {
  @Allow() idempotency_key?: string;
}
export class PreviewInvoiceDto extends InvoiceDraftFieldsDto {
  @Allow() invoice_id?: string;
}
export class UpdateInvoiceDto {
  @Allow() document_ids?: string[];
  @Allow() document_settings?:
    import('./document-settings').DocumentSettings | null;
  @Allow() recipient?: import('./document-settings').Recipient | null;
  @Allow() contact_id?: string | null;
  @Allow() seller_contact_id?: string | null;
  @Allow() expected_version?: number;
  @Allow()
  payment_terms?:
    import('./required-fields/validation').DraftPaymentTerms | null;
  @Allow() seller_snapshot?: Record<string, unknown>;
  @Allow() buyer_snapshot?: Record<string, unknown>;
  @Allow() issue_date?: string | null;
  @Allow() due_date?: string | null;
  @Allow() valid_until?: string | null;
  @Allow() delivery_date?: string | null;
  @Allow() service_period_start?: string | null;
  @Allow() service_period_end?: string | null;
  @Allow() buyer_reference?: string;
  @Allow() notes?: string;
  @IsOptional() @IsString() status?: string;
  /** Optional user reason, only together with status 'cancelled' on an issued invoice. */
  @IsOptional() @IsString() @MaxLength(2000) cancel_reason?: string;
  @Allow()
  @ValidateIf(
    (_o, value) =>
      Array.isArray(value) &&
      value.every((v) => v && typeof v === 'object' && !Array.isArray(v)),
  )
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  items?: InvoiceItemDto[];
}
export class ServiceEvidenceDto {
  @IsUUID() document_id!: string;
  @IsString() @MaxLength(4000) reason!: string;
}
export class ServiceAllocationDto {
  @IsUUID() item_id!: string;
  @Allow() gross!: number;
}
export class ServiceCommandDto {
  @IsIn(['receipt', 'complete', 'cancel', 'refund']) type!: string;
  @IsString() date!: string;
  @IsOptional() @IsUUID() item_id?: string;
  @IsOptional() @IsUUID() source_event_id?: string;
  @Allow() gross?: number;
  @IsOptional() @Equals(true) completed_confirmed?: true;
  @IsOptional() @Equals(true) nonperformance_confirmed?: true;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ServiceAllocationDto)
  allocations?: ServiceAllocationDto[];
}
export class ServiceEventDto {
  @IsUUID() idempotency_key!: string;
  @IsObject()
  @ValidateNested()
  @Type(() => ServiceCommandDto)
  command!: ServiceCommandDto;
  @IsOptional() @IsUUID() source_bank_id?: string;
  @IsObject()
  @ValidateNested()
  @Type(() => ServiceEvidenceDto)
  evidence!: ServiceEvidenceDto;
}
export class CompletedServiceItemDto {
  @IsUUID() item_id!: string;
  @IsUUID() idempotency_key!: string;
  @IsObject()
  @ValidateNested()
  @Type(() => ServiceEvidenceDto)
  evidence!: ServiceEvidenceDto;
}
export class MonthlyServicesDto {
  @IsUUID() idempotency_key!: string;
  @Equals(true) domestic_monthly_service_confirmed!: true;
  @Equals(true) separately_agreed_periods_confirmed!: true;
  @IsObject()
  @ValidateNested()
  @Type(() => ServiceEvidenceDto)
  evidence!: ServiceEvidenceDto;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CompletedServiceItemDto)
  completed_items?: CompletedServiceItemDto[];
}

export class PaymentDto {
  @IsOptional() @IsUUID() idempotency_key?: string;
  @IsOptional() @IsUUID() source_bank_id?: string;
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ServiceEvidenceDto)
  evidence?: ServiceEvidenceDto;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ServiceAllocationDto)
  allocations?: ServiceAllocationDto[];
  /** Brutto-Zahlbetrag Minor Units … */
  @IsOptional()
  amount?: number;

  /** … oder als Euro-Dezimal (String/Number). */
  @IsOptional()
  amount_eur?: string | number;

  @IsOptional()
  @IsString()
  booking_id?: string;

  @IsOptional()
  @IsString()
  bank_account_id?: string;

  @IsOptional()
  @IsString()
  paid_at?: string;
}

export class PaymentMatchApplyDto {
  @IsUUID() bank_id!: string;
}

export class CorrectionDto {
  @IsString() issue_date!: string;
  @IsIn(['agreed_repayment']) legal_ground!: 'agreed_repayment';
  @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
  @IsUUID() document_id!: string;
  @IsUUID() vat_pending_account_id!: string;
  /** Replay protection: same key and content returns the same correction. */
  @IsOptional() @IsUUID() idempotency_key?: string;
}

export class RefundDto {
  @IsUUID() source_payment_id!: string;
  @IsIn(['consideration', 'overpayment']) kind!:
    'consideration' | 'overpayment';
  @IsOptional() @IsUUID() correction_id?: string;
  @IsString() @IsNotEmpty() @MaxLength(32) amount_eur!: string;
  @IsString() refunded_at!: string;
  @IsUUID() bank_account_id!: string;
  @IsUUID() document_id!: string;
  @IsString() @IsNotEmpty() @MaxLength(256) reference!: string;
  @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
  @IsUUID() idempotency_key!: string;
  @IsOptional() @IsUUID() booking_id?: string;
}

export class PendingTaxDto {
  @IsString() application_date!: string;
  @IsString() @MaxLength(200) tax_office!: string;
  @IsString() @MaxLength(500) application_reference!: string;
  @Equals(true) application_confirmed!: true;
  @Equals(true) incomplete_invoice_confirmed!: true;
  @ValidateIf((_o, value) => value !== undefined)
  @IsIn(['monthly_services'])
  service_scope?: 'monthly_services';
  @ValidateIf(
    (o: PendingTaxDto, value) =>
      o.service_scope !== 'monthly_services' || value !== undefined,
  )
  @IsString()
  service_period_start?: string | null;
  @ValidateIf(
    (o: PendingTaxDto, value) =>
      o.service_scope !== 'monthly_services' || value !== undefined,
  )
  @IsString()
  service_period_end?: string | null;
  @ValidateIf(
    (o: PendingTaxDto, value) =>
      o.service_scope !== 'monthly_services' || value !== undefined,
  )
  @Equals(true)
  completed_single_period_confirmed?: true;
  @IsUUID() idempotency_key!: string;
}

export class FinalizeInvoiceDto {
  /** Owner assertion for missing seller tax identifiers only. */
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  force?: boolean;
  @ValidateIf((_o, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => MonthlyServicesDto)
  monthly_services?: MonthlyServicesDto;
  @IsOptional() @IsIn(['xrechnung', 'pdf', 'zugferd']) format?:
    'xrechnung' | 'pdf' | 'zugferd';
  @IsOptional()
  @IsIn(['domestic-standard', 'eu-reverse-charge'])
  business_case?: 'domestic-standard' | 'eu-reverse-charge';
  @IsOptional() @Equals(true) recipient_consent?: true;
  @ValidateIf((_object, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => PendingTaxDto)
  pending_tax?: PendingTaxDto;
}

export class SendInvoiceDto {
  /** Same narrow owner override as finalize, never a format conversion. */
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  force?: boolean;
  /** Explicit draft issuance format. Finalized originals are never converted. */
  @IsOptional() @IsIn(['xrechnung', 'pdf', 'zugferd']) format?:
    'xrechnung' | 'pdf' | 'zugferd';
  @IsOptional()
  @IsIn(['domestic-standard', 'eu-reverse-charge'])
  business_case?: 'domestic-standard' | 'eu-reverse-charge';
  @IsOptional() @Equals(true) recipient_consent?: true;
  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID()
  idempotency_key?: string;
  @IsOptional()
  @IsString()
  @MaxLength(254)
  to?: string;
  /** Kopien (sichtbar im E-Mail-Kopf). Maximal INVOICE_COPY_LIMIT pro Versand. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(INVOICE_COPY_LIMIT)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  cc?: string[];
  /** Verdeckte Kopien (nicht im E-Mail-Kopf sichtbar). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(INVOICE_COPY_LIMIT)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  bcc?: string[];
}

/** Explicit send of the archived cancellation document (Stornobeleg). */
export class SendCorrectionDto {
  @IsUUID()
  idempotency_key!: string;
  @IsOptional()
  @IsString()
  @MaxLength(254)
  to?: string;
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
