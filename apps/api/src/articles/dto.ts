import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';

/**
 * Preis-Eingabe: `net_price_eur` (Euro-Dezimal als String ODER Number,
 * deutsches Format ok) oder direkt `net_price` (Minor Units, Integer).
 */
export class CreateArticleDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  unit?: string;

  @IsOptional()
  @Type(() => Number)
  net_price_eur?: string | number;

  @IsOptional()
  @IsNumber()
  net_price?: number;

  @IsOptional()
  @Type(() => Number)
  tax_rate?: string | number;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Optional retry key (UUID), same contract as POST /v1/contacts. */
  @IsOptional()
  @IsUUID()
  idempotency_key?: string;
}

export class UpdateArticleDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  unit?: string;

  @IsOptional()
  @Type(() => Number)
  net_price_eur?: string | number;

  @IsOptional()
  @IsNumber()
  net_price?: number;

  @IsOptional()
  @Type(() => Number)
  tax_rate?: string | number;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Optional version check: the `version` the client last read. Articles
   * have no updated_at column; the version is a hash of the stored values. */
  @IsOptional()
  @Matches(/^[0-9a-f]{32}$/)
  expected_version?: string;
}
