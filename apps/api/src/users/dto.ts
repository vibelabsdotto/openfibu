import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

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
export class UpdateUserDto {
  @IsOptional()
  @IsIn(['owner', 'member'])
  role?: string;

  @IsOptional()
  disabled?: boolean;
}
