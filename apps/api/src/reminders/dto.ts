import { Allow, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';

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

/** "Als gemahnt markieren": sent_at and idempotency_key are checked in the service (own error codes). */
export class CreateReminderDto {
  @IsUUID()
  invoice_id!: string;

  @IsIn([1, 2, 3])
  level!: number;

  /** YYYY-MM-DD, valid and not after today in Berlin. */
  @Allow()
  sent_at?: unknown;

  @IsOptional()
  @IsString()
  notes?: string;

  @Allow()
  idempotency_key?: unknown;
}

/** One step: create the reminder and send it (POST /v1/reminders/send). */
export class RemindInvoiceDto extends SendReminderDto {
  @Allow()
  invoice_id!: string;

  @Allow()
  level!: number;

  /** Required to send a level again that was already sent or marked. */
  @Allow()
  resend?: unknown;
}

/** Read-only e-mail preview (POST /v1/reminders/preview). */
export class PreviewReminderDto {
  @Allow()
  invoice_id!: string;

  @Allow()
  level!: number;

  @Allow()
  to?: string;

  @Allow()
  cc?: string[];

  @Allow()
  bcc?: string[];
}

export class UpdateReminderDto {
  @IsOptional()
  @IsIn([1, 2, 3])
  level?: number;

  /** Same rule as on create: YYYY-MM-DD, not after today in Berlin. */
  @Allow()
  sent_at?: unknown;

  @IsOptional()
  @IsString()
  notes?: string;
}
