import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateNumberRangeDto {
  @IsString()
  @IsIn(['invoice', 'quote', 'receipt', 'donation'])
  kind!: string;

  @IsOptional()
  @IsString()
  prefix?: string;

  @IsOptional()
  @IsString()
  letter?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  current?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number | null;
}

export class UpdateNumberRangeDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  prefix?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  letter?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  current?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number | null;
}
