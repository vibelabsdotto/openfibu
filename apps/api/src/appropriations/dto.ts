import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { CHURCH_RATES, type ChurchRate, type ReserveKey } from './compute';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_EUR = 100_000_000_000;
const RESERVES = [
  'capital',
  'legal',
  'statutory',
  'board',
  'other',
  'joint',
  'purpose',
  'free',
  'replacement',
  'reallocation',
] as const satisfies readonly ReserveKey[];

export class YearQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(9998)
  year!: number;

  /** Only needed when two fiscal years end in this year. */
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  ends_on?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  include_drafts?: 'true' | 'false';
}
export class StatementsQueryDto extends YearQueryDto {
  /** statutory: shortened as the size class allows. */
  @IsOptional()
  @IsIn(['statutory', 'full'])
  layout?: 'statutory' | 'full';
}
export class CapitalAccountsQueryDto extends YearQueryDto {
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}

export class ReserveDto {
  @IsIn(RESERVES)
  key!: ReserveKey;

  /** EUR, moved into the reserve. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  add?: number;

  /** EUR, taken out of the reserve. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  release?: number;
}

export class PartnerAmountDto {
  @IsUUID()
  partner_id!: string;

  /** EUR, loss negative. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MAX_EUR)
  @Max(MAX_EUR)
  amount!: number;
}

export class ChurchTaxDto {
  @IsUUID()
  partner_id!: string;

  /** Per cent; 0: nothing to withhold. */
  @IsIn(CHURCH_RATES)
  rate!: ChurchRate;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  community?: string;
}

export class AppropriationPreviewDto {
  @IsInt()
  @Min(1900)
  @Max(9998)
  year!: number;

  /** Only needed when two fiscal years end in this year. */
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  ends_on?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(RESERVES.length)
  @ValidateNested({ each: true })
  @Type(() => ReserveDto)
  reserves?: ReserveDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => PartnerAmountDto)
  advances?: PartnerAmountDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => PartnerAmountDto)
  shares?: PartnerAmountDto[];

  /** EUR, KGaA only. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MAX_EUR)
  @Max(MAX_EUR)
  general_partners_share?: number;

  /** EUR before tax. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  distribution?: number;

  @IsOptional()
  @IsBoolean()
  credit_to_shares?: boolean;

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  resolved_on?: string | null;

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  payout_on?: string | null;

  /** One answer per natural person who gets a distribution. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => ChurchTaxDto)
  church_tax?: ChurchTaxDto[];
}

export class CreateAppropriationDto extends AppropriationPreviewDto {
  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint!: string;

  @IsUUID()
  idempotency_key!: string;

  /** The resolution; becomes the evidence of every booking. */
  @IsOptional()
  @IsUUID()
  document_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class ReverseAppropriationDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  reason!: string;
}
