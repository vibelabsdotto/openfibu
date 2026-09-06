import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  Matches,
} from 'class-validator';

/** Einladung: E-Mail + optionale Rolle (default member). */
export class InviteUserDto {
  @IsString()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsIn(['owner', 'member'])
  role?: string;
}

/** Rollenwechsel / Sperre. */
export class AcceptInvitationDto {
  @IsString()
  @Matches(/^vai_[0-9a-f]{64}$/)
  token!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password!: string;
}

export class UpdateUserDto {
  @IsOptional()
  @IsIn(['owner', 'member'])
  role?: string;

  @IsOptional()
  @IsBoolean()
  disabled?: boolean;
}
