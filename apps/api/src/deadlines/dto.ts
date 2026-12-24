import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { FEDERAL_STATES } from '../legal-forms/dto';

const DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

export class DeadlineQueryDto {
  @IsOptional()
  @Matches(DATE)
  from?: string;

  @IsOptional()
  @Matches(DATE)
  to?: string;

  /** Federal state for the public holidays while the profile names none. */
  @IsOptional()
  @IsIn(FEDERAL_STATES.map((s) => s.key))
  state?: string;
}

export class DeadlineDoneDto {
  @Matches(/^[a-z_]{1,60}$/)
  key!: string;

  @IsString()
  @Length(1, 40)
  period!: string;

  @IsBoolean()
  done!: boolean;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(500)
  note?: string;
}
