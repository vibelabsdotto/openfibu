import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

export const SKR_FRAMEWORKS = ['04'] as const;

export class CreateSkrDto {
  @IsString()
  @IsIn([...SKR_FRAMEWORKS])
  framework!: string;

  @IsString()
  @IsNotEmpty()
  number!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsBoolean()
  is_default?: boolean;

  @IsOptional()
  @IsBoolean()
  show_in_menu?: boolean;
}

export class UpdateSkrDto {
  @IsOptional()
  @IsString()
  @IsIn([...SKR_FRAMEWORKS])
  framework?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  number?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsBoolean()
  is_default?: boolean;

  @IsOptional()
  @IsBoolean()
  show_in_menu?: boolean;
}
