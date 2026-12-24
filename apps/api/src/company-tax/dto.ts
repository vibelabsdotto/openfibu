import { Type } from 'class-transformer';
import {
  IsInt,
  IsNumber,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';

const LIMIT = 1_000_000_000;

export class CompanyTaxQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/)
  date?: string;
}

export class ForecastQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2024)
  @Max(2032)
  year?: number;

  /** EUR, result of the whole year before corporate and trade tax. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-LIMIT)
  @Max(LIMIT)
  expected_profit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(LIMIT)
  corporate_loss_carryforward?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(LIMIT)
  trade_loss_carryforward?: number;

  /** EUR, expenses that must not reduce the tax and are not on their own
   * account. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(LIMIT)
  not_deductible?: number;
}
