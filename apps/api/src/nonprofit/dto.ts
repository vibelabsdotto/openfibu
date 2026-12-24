import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  RESERVE_KINDS,
  type ReserveKind,
  SPHERE_KEYS,
  type Sphere,
} from './rules';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_EUR = 100_000_000_000;

export class YearQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(9999)
  year?: number;

  @IsOptional()
  @IsIn(['json', 'csv', 'pdf'])
  format?: 'json' | 'csv' | 'pdf';
}

export class SphereBookingsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(9999)
  year?: number;

  /** `unassigned` (default), `all` or one sphere. */
  @IsOptional()
  @IsIn(['unassigned', 'all', ...SPHERE_KEYS])
  sphere?: 'unassigned' | 'all' | Sphere;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class SphereAssignmentDto {
  @IsUUID()
  booking_id!: string;

  /** null removes the assignment. */
  @IsOptional()
  @IsIn(SPHERE_KEYS)
  sphere?: Sphere | null;
}

export class AssignSpheresDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => SphereAssignmentDto)
  items!: SphereAssignmentDto[];
}

export class CreateReserveDto {
  @IsInt()
  @Min(1900)
  @Max(9999)
  year!: number;

  @IsIn(RESERVE_KINDS.map((k) => k.key))
  kind!: ReserveKind;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_EUR)
  amount!: number;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(500)
  purpose?: string;

  @IsOptional()
  @IsInt()
  @Min(1900)
  @Max(9999)
  planned_until?: number;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(2000)
  note?: string;

  /** Reserve that existed before the books start here. No limit check. */
  @IsOptional()
  @IsBoolean()
  opening?: boolean;
}

export class ReleaseReserveDto {
  @IsInt()
  @Min(1900)
  @Max(9999)
  year!: number;

  /** Default: everything that is left. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_EUR)
  amount?: number;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class ReceiptItemDto {
  @Matches(DAY)
  @IsISO8601({ strict: true })
  date!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_EUR)
  amount!: number;

  /** Membership fee instead of a donation. */
  @IsOptional()
  @IsBoolean()
  fee?: boolean;

  /** Verzicht auf die Erstattung von Aufwendungen. */
  @IsOptional()
  @IsBoolean()
  waiver?: boolean;

  /** Zuwendung in das zu erhaltende Vermögen (foundations). */
  @IsOptional()
  @IsBoolean()
  endowment?: boolean;

  @IsOptional()
  @IsUUID()
  booking_id?: string;
}

export class SaveReceiptDto {
  @IsIn(['money', 'goods', 'waiver'])
  kind!: 'money' | 'goods' | 'waiver';

  @IsOptional()
  @IsBoolean()
  collective?: boolean;

  @IsOptional()
  @IsUUID()
  contact_id?: string | null;

  @IsOptional()
  @IsUUID()
  partner_id?: string | null;

  /** Default: name and address of the contact. */
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(300)
  donor_name?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(500)
  donor_address?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(400)
  @ValidateNested({ each: true })
  @Type(() => ReceiptItemDto)
  items!: ReceiptItemDto[];

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  period_from?: string;

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  period_to?: string;

  /** Default: purposes of the company profile. */
  @IsOptional()
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(400)
  purpose?: string;

  /** Letzter Veranlagungszeitraum in the Freistellungsbescheid. */
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(40)
  assessment_period?: string;

  /** Confirms: no membership fee whose deduction is excluded. */
  @IsOptional()
  @IsBoolean()
  no_excluded_fee?: boolean;

  /** Foundations: not into the consumable assets. */
  @IsOptional()
  @IsBoolean()
  not_consumable?: boolean;

  // -- goods --
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(700)
  goods_description?: string;

  @IsOptional()
  @IsIn(['business', 'private', 'unknown'])
  goods_origin?: 'business' | 'private' | 'unknown';

  @IsOptional()
  @IsBoolean()
  goods_documents?: boolean;

  /** How the value was found; kept with the copy (§ 50 Abs. 7 EStDV). */
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(2000)
  value_basis?: string;

  /** Waiver: where the claim was granted beforehand (§ 10b Abs. 3 EStG). */
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(2000)
  waiver_basis?: string;
}

export class IssueReceiptDto {
  /** Default: city of the own company. */
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  place?: string;

  /** Default: today. */
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  issued_on?: string;
}

export class VoidReceiptDto {
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class ReceiptListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(9999)
  year?: number;

  @IsOptional()
  @IsIn(['draft', 'issued', 'void'])
  status?: 'draft' | 'issued' | 'void';
}
