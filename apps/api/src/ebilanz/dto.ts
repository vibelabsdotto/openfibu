import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import type { ClosingReport } from '../annual-accounts/xbrl';
import { ClosingIdDto, ClosingYearDto } from '../closings/dto';

const REPORTS = ['annual', 'opening'] as const;

export class EBilanzYearDto extends ClosingYearDto {
  @IsIn(REPORTS) report!: ClosingReport;
}
export class EBilanzClosingDto extends ClosingIdDto {
  @IsIn(REPORTS) report!: ClosingReport;
}
export class EBilanzTransmissionDto extends ClosingYearDto {
  @IsUUID() id!: string;
}
/** Fields next to the certificate. The PIN is used once and never stored. */
export class EBilanzSendDto {
  @IsString() @Matches(/^[^\p{Cc}]{1,64}$/u) pin!: string;
  @IsIn(['test', 'real']) mode!: 'test' | 'real';
  /** Real transmissions only: the owner confirms them in words. */
  @IsOptional() @IsIn(['send']) confirm?: 'send';
}
export class EBilanzClearDto {
  @IsString() @Matches(/\S/) @MaxLength(2000) reason!: string;
}
