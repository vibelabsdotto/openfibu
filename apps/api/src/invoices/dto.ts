import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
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
  description!: string;

  /** Menge als Dezimal-String oder Number (wird exakt via money.multiply gerechnet). */
  @IsOptional()
  quantity?: string | number;

  @IsOptional()
  @IsString()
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
  buyer_reference?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsArray()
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
  buyer_reference?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsArray()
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
  paid_at?: string;
}

export class SendInvoiceDto {
  @IsOptional()
  @IsString()
  to?: string;
}
