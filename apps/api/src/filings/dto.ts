import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

const PERIOD = /^\d{4}(?:-(?:0[1-9]|1[0-2]|Q[1-4]))?$/;
export class CreateFilingDto {
  @IsIn(['ustva']) kind!: 'ustva';
  @IsString() @Matches(PERIOD) period!: string;
  @IsIn(['soll', 'ist']) method!: 'soll' | 'ist';
  @IsString() @Matches(/\S/) @MaxLength(2000) reason!: string;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsUUID()
  replaces_id?: string;
}
export class CreateFilingEventDto {
  @IsIn(['submitted', 'accepted', 'rejected']) type!:
    'submitted' | 'accepted' | 'rejected';
  @IsUUID() document_id!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) reference!: string;
  @IsString() @Matches(/\S/) @MaxLength(2000) note!: string;
}
export class FilingIdDto {
  @IsUUID() id!: string;
}
function queryInteger({ value }: { value: unknown }): unknown {
  return typeof value === 'string' && /^\d+$/.test(value)
    ? Number(value)
    : value;
}
export class ListFilingsDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(['true', 'false'])
  archived?: string;
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  page = 1;
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 25;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(['ustva'])
  kind?: 'ustva';
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @Matches(PERIOD)
  period?: string;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(['soll', 'ist'])
  method?: 'soll' | 'ist';
}
