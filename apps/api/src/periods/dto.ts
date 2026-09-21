import {
  Equals,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PERIOD_LOCK_VERSION } from './period-lock';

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

export class PeriodLockDto {
  @Equals(PERIOD_LOCK_VERSION)
  version!: typeof PERIOD_LOCK_VERSION;

  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint!: string;

  @IsUUID()
  idempotency_key!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
