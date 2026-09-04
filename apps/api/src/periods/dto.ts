import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Optionale Notiz für Perioden-Lock/Unlock (Audit-Grund). */
export class PeriodNoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
