import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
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
export class CreateClosingDto {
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
