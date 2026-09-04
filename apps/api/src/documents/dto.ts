import {
  IsDateString,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

export class CreateDocumentDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  number?: string;

  @IsDateString()
  date!: string;

  @IsOptional()
  @IsString()
  info?: string;
}

export class UpdateDocumentDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  number?: string;

  @IsOptional()
  @IsDateString()
  date?: string;

  @IsOptional()
  @IsString()
  info?: string;
}
