import {
  IsDateString,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

/**
 * Strukturierte Belegangaben (Migration 0067), alle optional:
 * `counterparty` (Gegenpartei laut Beleg), `total_amount_eur`
 * (Bruttobetrag als Euro-Dezimal, deutsches Format ok, in `currency`)
 * und `currency` (ISO 4217). Der Service prüft Format und Kombination;
 * nichts wird aus `info` oder der Datei abgeleitet.
 */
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

  @IsOptional()
  @IsString()
  counterparty?: string;

  @IsOptional()
  total_amount_eur?: string | number | null;

  @IsOptional()
  currency?: string | null;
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

  @IsOptional()
  @IsString()
  counterparty?: string;

  @IsOptional()
  total_amount_eur?: string | number | null;

  @IsOptional()
  currency?: string | null;
}
