import { Type } from 'class-transformer';
import {
  IsArray,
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
} from 'class-validator';

export class InvoiceItemDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsOptional()
  @IsString()
  article_id?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  description!: string;

  /** Menge als Dezimal-String oder Number (wird exakt via money.multiply gerechnet). */
  @IsOptional()
  quantity?: string | number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  unit?: string;

  /** Netto-Einzelpreis in Minor Units (SCALE=4). Alternativ net_price_eur. */
  @IsOptional()
  net_price?: number;

  /** Netto-Einzelpreis als Euro-Dezimal (String oder Number, deutsches Format ok). */
  @IsOptional()
  net_price_eur?: string | number;

  @IsOptional()
  tax_rate?: string | number;
}

export class CreateInvoiceDto {
  @IsOptional()
  @IsIn(['invoice', 'quote'])
  document_type?: string;

  @IsOptional()
  @IsString()
  contact_id?: string | null;

  @IsOptional()
  @IsObject()
  seller_snapshot?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  buyer_snapshot?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  issue_date?: string;

  @IsOptional()
  @IsString()
  due_date?: string;

  @IsOptional()
  @IsString()
  valid_until?: string;

  @IsOptional()
  @IsString()
  delivery_date?: string;

  /** Käufer-Referenz/Leitweg-ID (BT-10) — landet im buyer_snapshot. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  buyer_reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  items?: InvoiceItemDto[];
}

export class UpdateInvoiceDto {
  @IsOptional()
  @IsString()
  contact_id?: string | null;

  @IsOptional()
  @IsObject()
  seller_snapshot?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  buyer_snapshot?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  issue_date?: string;

  @IsOptional()
  @IsString()
  due_date?: string;

  @IsOptional()
  @IsString()
  valid_until?: string;

  @IsOptional()
  @IsString()
  delivery_date?: string;

  /** Käufer-Referenz/Leitweg-ID (BT-10) — landet im buyer_snapshot. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  buyer_reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  notes?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  items?: InvoiceItemDto[];
}

export class PaymentDto {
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

export class CorrectionDto {
  @IsString() issue_date!: string;
  @IsIn(['agreed_repayment']) legal_ground!: 'agreed_repayment';
  @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
  @IsUUID() document_id!: string;
  @IsUUID() vat_pending_account_id!: string;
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

export class FinalizeInvoiceDto {
  @IsOptional() @IsIn(['xrechnung', 'pdf']) format?: 'xrechnung' | 'pdf';
  @IsOptional()
  @IsIn(['domestic-standard'])
  business_case?: 'domestic-standard';
  @IsOptional() @Equals(true) recipient_consent?: true;
}

export class SendInvoiceDto {
  @IsOptional()
  @IsString()
  @MaxLength(254)
  to?: string;
}
