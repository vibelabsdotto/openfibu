import { Allow, IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

/** Validated in the shared policy so invoice/reminder error codes agree. */
export class SendReminderDto {
  @Allow()
  idempotency_key!: string;

  @Allow()
  to?: string;

  @Allow()
  cc?: string[];

  @Allow()
  bcc?: string[];
}

export class CreateReminderDto {
  @IsString()
  @IsNotEmpty()
  invoice_id!: string;

  @IsIn([1, 2, 3])
  level!: number;

  @IsOptional()
  @IsString()
  sent_at?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateReminderDto {
  @IsOptional()
  @IsIn([1, 2, 3])
  level?: number;

  @IsOptional()
  @IsString()
  sent_at?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
