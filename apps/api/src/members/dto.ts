import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsObject,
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
import { DISTRIBUTION_KEYS, type DistributionKey } from './plan';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_EUR = 100_000_000_000;

export class FeeRunInputDto {
  @IsIn(['membership', 'housing'])
  kind!: 'membership' | 'housing';

  @Matches(DAY)
  @IsISO8601({ strict: true })
  period_from!: string;

  @Matches(DAY)
  @IsISO8601({ strict: true })
  period_to!: string;

  /** Budget (Hausgeld) or annual statement (Nachschuss); housing only. */
  @IsOptional()
  @IsUUID()
  plan_id?: string;
}

export class CreateFeeRunDto extends FeeRunInputDto {
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  label?: string;

  @Matches(DAY)
  @IsISO8601({ strict: true })
  due_on!: string;
}

export class FeeItemDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  amount!: number;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Either a money account with a date, or an imported bank movement. */
export class FeePaymentDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  item_ids!: string[];

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  paid_on?: string;

  @IsOptional()
  @IsUUID()
  coa_id?: string;

  @IsOptional()
  @IsUUID()
  bank_booking_id?: string;
}

export class ReasonDto {
  @trim()
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  reason!: string;
}

export class PlanQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(9999)
  year?: number;

  @IsOptional()
  @IsIn(['budget', 'statement'])
  kind?: 'budget' | 'statement';
}

export class PlanOutputQueryDto {
  @IsOptional()
  @IsIn(['json', 'csv', 'pdf'])
  format?: 'json' | 'csv' | 'pdf';

  /** Only the sheet of this unit. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  unit?: string;
}

export class PlanPositionDto {
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  cost_type!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MAX_EUR)
  @Max(MAX_EUR)
  amount!: number;

  @IsIn(DISTRIBUTION_KEYS.map((k) => k.key))
  distribution_key!: DistributionKey;

  /** Usage or other weight per unit key. */
  @IsOptional()
  @IsObject()
  values?: Record<string, number>;

  @IsOptional()
  @IsBoolean()
  from_reserve?: boolean;

  /** VAT charged by the suppliers, contained in the amount. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MAX_EUR)
  @Max(MAX_EUR)
  input_tax?: number;

  /** Rate for owners with VAT. */
  @IsOptional()
  @IsIn([7, 19])
  tax_rate?: 7 | 19;
}

export class OtherAssetDto {
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  label!: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MAX_EUR)
  @Max(MAX_EUR)
  amount?: number | null;
}

export class SavePlanDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PlanPositionDto)
  positions!: PlanPositionDto[];

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  reserve_amount!: number;

  /** Balance of the maintenance reserve at the start of the year. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MAX_EUR)
  @Max(MAX_EUR)
  reserve_opening?: number;

  /** Essential common property that is not in the books. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => OtherAssetDto)
  other_assets?: OtherAssetDto[];

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(4000)
  note?: string;
}

export class CreatePlanDto extends SavePlanDto {
  @IsIn(['budget', 'statement'])
  kind!: 'budget' | 'statement';

  @IsInt()
  @Min(1900)
  @Max(9999)
  year!: number;
}

export class ResolvePlanDto {
  @Matches(DAY)
  @IsISO8601({ strict: true })
  resolved_on!: string;
}
