import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PARTNER_ACCOUNT_PURPOSES } from './accounts';
import { ACTIVITIES, type Activity, type PartnerRole } from './types';

export const FEDERAL_STATES = [
  { key: 'BW', label: 'Baden-Württemberg' },
  { key: 'BY', label: 'Bayern' },
  { key: 'BE', label: 'Berlin' },
  { key: 'BB', label: 'Brandenburg' },
  { key: 'HB', label: 'Bremen' },
  { key: 'HH', label: 'Hamburg' },
  { key: 'HE', label: 'Hessen' },
  { key: 'MV', label: 'Mecklenburg-Vorpommern' },
  { key: 'NI', label: 'Niedersachsen' },
  { key: 'NW', label: 'Nordrhein-Westfalen' },
  { key: 'RP', label: 'Rheinland-Pfalz' },
  { key: 'SL', label: 'Saarland' },
  { key: 'SN', label: 'Sachsen' },
  { key: 'ST', label: 'Sachsen-Anhalt' },
  { key: 'SH', label: 'Schleswig-Holstein' },
  { key: 'TH', label: 'Thüringen' },
] as const;

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
/** Calendar day; IsISO8601 strict rejects days that do not exist. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Largest amount the money columns and JSON numbers carry exactly. */
const MAX_EUR = 100_000_000_000;

export class ManagerDto {
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  role?: string;

  /** Chair of the board (§ 80 Abs. 1 Satz 2 AktG). */
  @IsOptional()
  @IsBoolean()
  chair?: boolean;
}

export class PutProfileDto {
  @Matches(DAY)
  @IsISO8601({ strict: true })
  valid_from!: string;

  @IsString()
  @IsNotEmpty()
  legal_form!: string;

  /** Default: first activity of the legal form. */
  @IsOptional()
  @IsIn(ACTIVITIES.map((a) => a.key))
  activity?: Activity;

  /** Default: recommendation of the legal form. */
  @IsOptional()
  @IsIn(['euer', 'balance', 'records'])
  profit_method?: 'euer' | 'balance' | 'records';

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  founded_on?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  fiscal_year_start_month?: number;

  @IsOptional()
  @IsIn(['regular', 'small_business', 'exempt'])
  vat_status?: 'regular' | 'small_business' | 'exempt';

  @IsOptional()
  @IsIn(['soll', 'ist'])
  vat_method?: 'soll' | 'ist';

  @IsOptional()
  @IsIn(['monthly', 'quarterly', 'yearly'])
  vat_period?: 'monthly' | 'quarterly' | 'yearly';

  @IsOptional()
  @IsBoolean()
  vat_extension?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(2000)
  trade_tax_rate?: number | null;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  municipality?: string;

  @IsOptional()
  @IsIn(FEDERAL_STATES.map((s) => s.key))
  federal_state?: string | null;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  tax_office?: string;

  @IsOptional()
  @IsBoolean()
  tax_advisor?: boolean;

  @IsOptional()
  @IsBoolean()
  charitable?: boolean;

  @IsOptional()
  @IsIn(['exemption', 'determination'])
  charitable_notice_kind?: 'exemption' | 'determination' | null;

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  charitable_notice_date?: string | null;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(2000)
  charitable_purposes?: string;

  @IsOptional()
  @IsBoolean()
  corporate_tax_option?: boolean;

  @IsOptional()
  @IsBoolean()
  in_formation?: boolean;

  @IsOptional()
  @IsBoolean()
  in_liquidation?: boolean;

  @IsOptional()
  @IsIn(['HRA', 'HRB', 'GnR', 'PR', 'GsR', 'VR', 'StiftR'])
  register_type?: string | null;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  register_court?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  register_number?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  registered_office?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ManagerDto)
  management?: ManagerDto[];

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  supervisory_board_chair?: string;

  /** EUR */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  share_capital?: number | null;

  /** Percent */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  reserve_rate?: number | null;

  /** EUR */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  reserve_minimum?: number | null;

  /** Percent of the share capital */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  reserve_cap_rate?: number | null;

  @IsOptional()
  @IsIn(['micro', 'small', 'medium', 'large'])
  size_class?: 'micro' | 'small' | 'medium' | 'large' | null;

  @IsOptional()
  @IsObject()
  extras?: Record<string, unknown>;
}

export class SaveProfileDto extends PutProfileDto {
  /** true: check and show the effect, write nothing. */
  @IsOptional()
  @IsBoolean()
  dry_run?: boolean;

  /** updated_at the client last read for this state; differs → 409. */
  @IsOptional()
  @IsISO8601({ strict: true })
  expected_updated_at?: string;
}

export class UpdatePartnerDto {
  @IsOptional()
  @IsIn([
    'owner',
    'general_partner',
    'limited_partner',
    'shareholder',
    'member',
    'unit_owner',
    'silent',
  ])
  role?: PartnerRole;

  @IsOptional()
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsUUID()
  contact_id?: string | null;

  @IsOptional()
  @IsBoolean()
  natural_person?: boolean;

  @IsOptional()
  @IsBoolean()
  managing?: boolean;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  member_number?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9)
  account_digit?: number | null;

  /** Own SKR04 accounts by purpose; needed from the eleventh partner on. */
  @IsOptional()
  @IsObject()
  accounts?: Partial<Record<(typeof PARTNER_ACCOUNT_PURPOSES)[number], string>>;

  /** EUR */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  contribution?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  contribution_paid?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  liability_amount?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  share_parts?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  share_count?: number | null;

  @IsOptional()
  @IsBoolean()
  loss_participation?: boolean;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  unit_label?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1_000_000)
  unit_count?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_EUR)
  fee_amount?: number | null;

  @IsOptional()
  @IsIn(['monthly', 'quarterly', 'half_yearly', 'yearly'])
  fee_interval?: string | null;

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  joined_on?: string | null;

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  left_on?: string | null;

  @IsOptional()
  @IsObject()
  extras?: Record<string, unknown>;
}

export class CreatePartnerDto extends UpdatePartnerDto {
  @IsIn([
    'owner',
    'general_partner',
    'limited_partner',
    'shareholder',
    'member',
    'unit_owner',
    'silent',
  ])
  declare role: PartnerRole;

  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  declare name: string;
}

export class ProfileQueryDto {
  /** State on this date; default today. */
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  date?: string;
}

/** Own company as invoice sender; becomes the contact of type `own`. */
export class SetupCompanyDto {
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(320)
  email?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  phone?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  street?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(20)
  zip?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  city?: string;

  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  country?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(50)
  tax_number?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(50)
  vat_id?: string;
}

export class CompanySetupDto {
  @IsObject()
  @ValidateNested()
  @Type(() => PutProfileDto)
  profile!: PutProfileDto;

  @IsObject()
  @ValidateNested()
  @Type(() => SetupCompanyDto)
  company!: SetupCompanyDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreatePartnerDto)
  partners?: CreatePartnerDto[];
}
