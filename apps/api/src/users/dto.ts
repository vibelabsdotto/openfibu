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

/** Öffentliche Ersterfassung / Registrierung: E-Mail, optionaler Name,
 * Passwort mit derselben 12..128-Richtlinie wie die Einlösung. */
export class PublicAccountDto {
  @IsString()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password!: string;
}

/** Bestätigungslink einer Registrierung mit eigenem Unternehmen. */
export class ConfirmSignUpDto {
  @IsString()
  @Matches(/^vas_[0-9a-f]{64}$/)
  token!: string;

  /** Das Passwort aus der Registrierung. */
  @IsString()
  @MaxLength(128)
  password!: string;
}

/** Öffentliche Registrierung öffnen/schließen (nur Owner-Session). */
export class RegistrationPolicyDto {
  @IsBoolean()
  registrationOpen!: boolean;
}

export class UpdateUserDto {
  @IsOptional()
  @IsIn(['owner', 'member'])
  role?: string;

  @IsOptional()
  @IsBoolean()
  disabled?: boolean;
}
