import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
export const DECISION_KINDS = [
  'fiscal_basis',
  'opening',
  'carryforward',
  'result',
  'reserve',
  'notes',
  'tax_reconciliation',
  'reconciliations',
] as const;
export class ClosingDecisionDto {
  @IsIn(DECISION_KINDS) kind!: (typeof DECISION_KINDS)[number];
  @IsUUID() document_id!: string;
  @IsString() @Matches(/\S/) @MaxLength(2000) note!: string;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(-Number.MAX_SAFE_INTEGER)
  @Max(Number.MAX_SAFE_INTEGER)
  amount?: number;
}
/** Last day of the fiscal year, where two end in the same calendar year. */
export class EndsOnDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  ends_on?: string;
}
export class CreateClosingDto extends EndsOnDto {
  @IsInt() @Min(1900) @Max(9998) year!: number;
  @IsString() @Matches(/\S/) @MaxLength(2000) reason!: string;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsUUID()
  replaces_id?: string;
  @IsArray()
  @ArrayMaxSize(8)
  @ArrayUnique((d: ClosingDecisionDto) => d.kind)
  @ValidateNested({ each: true })
  @Type(() => ClosingDecisionDto)
  decisions: ClosingDecisionDto[] = [];
}
export class ClosingEventDto {
  @IsIn(['approved_preparation', 'rejected']) type!:
    'approved_preparation' | 'rejected';
  @IsUUID() document_id!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) reference!: string;
  @IsString() @Matches(/\S/) @MaxLength(2000) note!: string;
}
export class ClosingIdDto {
  @IsUUID() id!: string;
}
export class ClosingDocumentIdDto extends ClosingIdDto {
  @IsUUID() documentId!: string;
}
function integer({ value }: { value: unknown }) {
  return typeof value === 'string' && /^\d+$/.test(value)
    ? Number(value)
    : value;
}
export class ListClosingsDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(['true', 'false'])
  archived?: string;
  @Transform(integer) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page = 1;
  @Transform(integer) @IsInt() @Min(1) @Max(100) limit = 25;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(integer)
  @IsInt()
  @Min(1900)
  @Max(9998)
  year?: number;
}

export const INPUT_KINDS = [
  'answers',
  'adjustments',
  'deferrals',
  'account_positions',
  'resolution',
  // Without a balance sheet.
  'euer_lines',
  'partner_amounts',
] as const;
export class ClosingYearDto {
  @Transform(integer) @IsInt() @Min(1900) @Max(9998) year!: number;
}
export class ClosingYearFileDto extends ClosingYearDto {
  @Matches(/^[\w.-]{1,120}$/) name!: string;
}
export class ClosingProposalDto extends ClosingYearDto {
  @Matches(/^[a-z0-9-]{1,40}$/) key!: string;
}
export class BookClosingDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(2000)
  reason?: string;
  /** What the person confirmed, `key:amount` of each entry booked first. */
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  expected?: string[];
}
export class ClosingFileDto extends ClosingIdDto {
  @Matches(/^[\w.-]{1,120}$/) name!: string;
}
/** Money in EUR as entered. account_positions holds positions of the E-Bilanz
 * or, without a balance sheet, groups of the Anlage AVEÜR. answers and account_positions are merged into what
 * is stored, null removes an entry; the other kinds replace it. */
export class ClosingInputDto {
  @IsIn(INPUT_KINDS) kind!: (typeof INPUT_KINDS)[number];
  @IsObject() data!: Record<string, unknown>;
}
export class ClosingItemDto {
  @IsString() @Matches(/^[a-z_:]{1,60}$/) key!: string;
  @IsIn(['open', 'done', 'not_applicable']) status!:
    'open' | 'done' | 'not_applicable';
  @IsOptional() @IsString() @MaxLength(2000) reason?: string;
  /** Fingerprint of the figures that were looked at. */
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) fingerprint?: string;
}
export class ClosingSubmissionDto {
  @IsString() @Matches(/^[a-z_]{1,40}$/) package!: string;
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  submitted_on!: string;
  @IsUUID() document_id!: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}
