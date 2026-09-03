import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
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
}
