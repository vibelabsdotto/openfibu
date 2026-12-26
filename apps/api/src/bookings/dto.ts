import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsObject,
  Min,
  Max,
  MaxLength,
  Matches,
  MinLength,
  IsDateString,
  IsDefined,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SPHERE_KEYS, type Sphere } from '../nonprofit/rules';

export class PostingPreviewDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class PostingDto extends PostingPreviewDto {
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint!: string;

  @IsUUID()
  idempotency_key!: string;
}

export class WholeCentsDto {
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint!: string;
}

export class RoundingDifferenceDto extends WholeCentsDto {
  /** Booked on the last day of this month. */
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  period!: string;
}

export class CapitalClassificationDto {
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  @Matches(/\S/)
  reason!: string;
  @IsUUID()
  document_id!: string;
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint!: string;
}

export const BOOKING_TYPES = ['bank', 'entry'] as const;
export const BOOKING_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF'] as const;
/** Schreibstatus ab Phase 1a: `draft` (veränderbar) oder `posted` (fix). */
export const BOOKING_WRITE_STATUS = ['draft', 'posted'] as const;

/**
 * Geld-Eingabe: `amount_eur` (Euro-Dezimal String/Number, deutsches
 * Format ok) gewinnt vor `amount` (Minor Units, Integer).
 * `@IsDefined()` statt Typ-Checks, damit beide Formen plus
 * deutsche Dezimalstrings durchkommen (Service parst via money.ts).
 */
export class BookingTaxDto {
  @IsOptional()
  @IsString()
  tax_category?: string | null;
  @IsOptional()
  @IsString()
  tax_subcase?: string | null;
  @IsOptional()
  @IsIn(['known', 'not-applicable', 'unknown'])
  tax_rate_status?: 'known' | 'not-applicable' | 'unknown';
  @IsOptional()
  tax_rate?: string | number | null;
  @IsOptional()
  @IsIn([
    'deductible',
    'not-deductible',
    'to-apportion',
    'not-applicable',
    'unknown',
  ])
  input_tax_deduction?:
    | 'deductible'
    | 'not-deductible'
    | 'to-apportion'
    | 'not-applicable'
    | 'unknown';
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  input_tax_deduction_percent?: number | null;
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  input_tax_deduction_basis?: string | null;
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  input_tax_deduction_reason?: string | null;
  @IsOptional()
  @IsObject()
  tax_context?: Record<string, unknown>;
  @IsOptional()
  @IsIn(['manual', 'payment'])
  posting_kind?: 'manual' | 'payment';
}

export class CreateBookingDto extends BookingTaxDto {
  /** Bereich gemeinnütziger Organisationen (Tabelle booking_spheres). */
  @IsOptional()
  @IsIn([...SPHERE_KEYS])
  sphere?: Sphere;

  @IsOptional()
  @IsUUID()
  document_id?: string;

  @IsIn([...BOOKING_TYPES])
  type!: string;

  @IsOptional()
  @IsUUID()
  parent_booking_id?: string | null;

  @IsDateString()
  booking_date!: string;

  @IsOptional()
  @IsDateString()
  tax_date?: string | null;

  @IsOptional()
  @IsUUID()
  coa_id?: string | null;

  @IsOptional()
  @IsUUID()
  counter_coa_id?: string | null;

  @IsOptional()
  tax_amount_eur?: string | number;

  @IsOptional()
  tax_amount?: number;

  @IsDefined()
  amount_eur!: string | number;

  @IsOptional()
  amount?: number;

  /**
   * Phase 1a: Default `draft`; Festschreibung ist eine ausdrückliche Aktion.
   * `draft` für unkontierte Vorstufen (z. B. Bankimport), die später per
   * Update kategorisiert und per POST /:id/post festgeschrieben werden.
   */
  @IsOptional()
  @IsIn([...BOOKING_WRITE_STATUS])
  status?: string;

  @IsOptional()
  @IsIn([...BOOKING_CURRENCIES])
  currency?: string;

  @IsOptional()
  @IsUUID()
  contact_id?: string | null;

  @IsOptional()
  @IsUUID()
  category_id?: string | null;

  @IsOptional()
  @IsString()
  document_number?: string;

  @IsOptional()
  @IsString()
  foreign_iban?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  /** Herleitung (Agent-Begründung, Kursrechnung), getrennt vom kurzen Buchungstext. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  rationale?: string;
}

/** Split-Kind: erbt Datum vom Bank-Kopf, wenn keins mitkommt. */
export class CreateBookingEntryDto extends BookingTaxDto {
  /** Bereich gemeinnütziger Organisationen (Tabelle booking_spheres). */
  @IsOptional()
  @IsIn([...SPHERE_KEYS])
  sphere?: Sphere;

  @IsOptional()
  @IsUUID()
  document_id?: string;

  @IsOptional()
  @IsDateString()
  booking_date?: string;

  @IsOptional()
  @IsDateString()
  tax_date?: string | null;

  @IsOptional()
  @IsUUID()
  coa_id?: string | null;

  @IsOptional()
  @IsUUID()
  counter_coa_id?: string | null;

  @IsOptional()
  tax_amount_eur?: string | number;

  @IsOptional()
  tax_amount?: number;

  @IsDefined()
  amount_eur!: string | number;

  @IsOptional()
  amount?: number;

  /**
   * Phase 1a: Default `draft`; Festschreibung ist eine ausdrückliche Aktion.
   * `draft` für unkontierte Vorstufen (z. B. Bankimport), die später per
   * Update kategorisiert und per POST /:id/post festgeschrieben werden.
   */
  @IsOptional()
  @IsIn([...BOOKING_WRITE_STATUS])
  status?: string;

  @IsOptional()
  @IsIn([...BOOKING_CURRENCIES])
  currency?: string;

  @IsOptional()
  @IsUUID()
  contact_id?: string | null;

  @IsOptional()
  @IsUUID()
  category_id?: string | null;

  @IsOptional()
  @IsString()
  document_number?: string;

  @IsOptional()
  @IsString()
  foreign_iban?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  /** Herleitung (Agent-Begründung, Kursrechnung), getrennt vom kurzen Buchungstext. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  rationale?: string;
}

export class UpdateBookingDto extends BookingTaxDto {
  @IsOptional()
  @IsIn([...BOOKING_TYPES])
  type?: string;

  @IsOptional()
  @IsDateString()
  booking_date?: string;

  @IsOptional()
  @IsDateString()
  tax_date?: string | null;

  @IsOptional()
  @IsUUID()
  coa_id?: string | null;

  @IsOptional()
  @IsUUID()
  counter_coa_id?: string | null;

  @IsOptional()
  tax_amount_eur?: string | number;

  @IsOptional()
  tax_amount?: number;

  @IsOptional()
  amount_eur?: string | number;

  @IsOptional()
  amount?: number;

  /** Phase 1a: nur `draft` → `posted` ist zulässig (kein Zurück). */
  @IsOptional()
  @IsIn([...BOOKING_WRITE_STATUS])
  status?: string;

  @IsOptional()
  @IsIn([...BOOKING_CURRENCIES])
  currency?: string;

  @IsOptional()
  @IsUUID()
  contact_id?: string | null;

  @IsOptional()
  @IsUUID()
  category_id?: string | null;

  @IsOptional()
  @IsString()
  document_number?: string;

  @IsOptional()
  @IsString()
  foreign_iban?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  /** Herleitung (Agent-Begründung, Kursrechnung), getrennt vom kurzen Buchungstext. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  rationale?: string;
}

export class LinkDocumentDto {
  @IsUUID()
  document_id!: string;
}

/**
 * Schreibfreie Prüfung eines noch nicht gespeicherten Kontierungsentwurfs.
 * Geldbeträge folgen demselben Doppelformat wie `CreateBookingDto`
 * (`amount_eur` als Dezimalstring gewinnt vor `amount` als Minor-Integer).
 */
/**
 * Ausdrückliche Zuordnung genau eines Entwurfs an eine Bankquelle.
 * Kein implizites Matching: der Befehl nennt die konkrete Zeile.
 */
export class AssignBankEntryDto {
  @IsUUID()
  entry_id!: string;
}

export class KontierungPositionDto {
  @IsUUID()
  coa_id!: string;

  @IsUUID()
  counter_coa_id!: string;

  @IsOptional()
  amount_eur?: string | number;

  @IsOptional()
  @IsInt()
  amount?: number;

  @IsOptional()
  @IsString()
  tax_category?: string | null;

  @IsOptional()
  @IsString()
  tax_subcase?: string | null;

  @IsOptional()
  @IsIn(['known', 'not-applicable', 'unknown'])
  tax_rate_status?: 'known' | 'not-applicable' | 'unknown';

  @IsOptional()
  tax_rate?: string | number | null;

  @IsOptional()
  @IsIn([
    'deductible',
    'not-deductible',
    'to-apportion',
    'not-applicable',
    'unknown',
  ])
  input_tax_deduction?:
    | 'deductible'
    | 'not-deductible'
    | 'to-apportion'
    | 'not-applicable'
    | 'unknown';

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  input_tax_deduction_percent?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  input_tax_deduction_basis?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  input_tax_deduction_reason?: string | null;

  @IsOptional()
  @IsObject()
  tax_context?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class KontierungPreviewDto extends BookingTaxDto {
  @IsOptional()
  @IsUUID()
  document_id?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string;

  /** Herleitung; gespeichert am Entwurf, nicht Teil des Fingerprints. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  rationale?: string;

  @IsUUID()
  bank_id!: string;

  @IsOptional()
  @IsUUID()
  coa_id?: string | null;

  @IsOptional()
  @IsUUID()
  counter_coa_id?: string | null;

  @IsOptional()
  amount_eur?: string | number;

  @IsOptional()
  @IsInt()
  amount?: number;

  /** Bankbetrag statt Netto; der Server teilt ihn in Netto und Steuer auf. */
  @IsOptional()
  gross_amount_eur?: string | number;

  @IsOptional()
  @IsDateString()
  booking_date?: string;

  @IsOptional()
  @IsDateString()
  tax_date?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => KontierungPositionDto)
  positions?: KontierungPositionDto[];

  /** Ausgleich einer offenen Verbindlichkeit aus diesem Beleg (Konten, Betrag, Steuer leitet der Server ab). */
  @IsOptional()
  @IsUUID()
  settles_document_id?: string | null;
}

export class KontierungDto extends KontierungPreviewDto {
  /** Bereich gemeinnütziger Organisationen (Tabelle booking_spheres). */
  @IsOptional()
  @IsIn([...SPHERE_KEYS])
  sphere?: Sphere;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint!: string;

  @IsUUID()
  idempotency_key!: string;
}

/** Gleiche Kontierung für mehrere Bankumsätze. Bankseite, Richtung und
 * Betrag bestimmt der Server je Umsatz. */
export class BulkKontierungPreviewDto extends BookingTaxDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  bank_ids!: string[];

  /** Das Konto neben der Bank. */
  @IsUUID()
  account_id!: string;

  @IsOptional()
  @IsUUID()
  document_id?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  rationale?: string;

  /** Ein Steuerdatum für alle, oder `booking_date`: je Umsatz sein Tag. */
  @IsOptional()
  @Matches(/^(\d{4}-\d{2}-\d{2}|booking_date)$/)
  tax_date?: string | null;
}

export class BulkKontierungDto extends BulkKontierungPreviewDto {
  /** Bereich gemeinnütziger Organisationen (Tabelle booking_spheres). */
  @IsOptional()
  @IsIn([...SPHERE_KEYS])
  sphere?: Sphere;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint!: string;

  @IsUUID()
  idempotency_key!: string;
}

export class BookingEvidenceDto {
  @IsIn(['original', 'internal_exception', 'capture_review'])
  kind!: 'original' | 'internal_exception' | 'capture_review';
  @IsUUID()
  document_id!: string;
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  reason?: string;
  @IsOptional()
  @IsBoolean()
  no_input_vat?: boolean;
}

export class BookingCapturePolicyDto {
  @IsInt()
  @Min(0)
  @Max(366)
  general_capture_days!: number;
  @IsInt()
  @Min(1)
  @Max(366)
  draft_post_days!: number;
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  cash_coa_ids!: string[];
  @IsString()
  @MaxLength(100)
  timezone!: string;
  @IsString()
  @MinLength(10)
  @MaxLength(4000)
  reason!: string;
}

/** Storno-Grund (optional, landet im Audit-Ereignis). */
export class ReverseBookingDto {
  @IsOptional()
  @IsString()
  reason?: string;

  /** Tag des Stornos. Ohne Angabe: Tag der Buchung, sonst erster offener Tag. */
  @IsOptional()
  @IsDateString()
  date?: string;
}
