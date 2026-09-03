import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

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
