import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { PeriodLockDto, PeriodNoteDto } from './dto';
import { PeriodsService } from './periods.service';

@Controller('v1/periods')
export class PeriodsController {
  constructor(private readonly periods: PeriodsService) {}

  @Get()
  list() {
    return this.periods.list();
  }

  /** Monatsübersicht: Zustand, Buchungszahlen, Summen und Sperrverlauf je Monat. */
  @Get('overview')
  overview() {
    return this.periods.overview();
  }

  @Post(':period/lock')
  lock(
    @Param('period') period: string,
    @Body() dto: PeriodNoteDto,
    @Auth() auth: AuthContext,
  ) {
    return this.periods.lock(period, auth.email, dto.note);
  }

  @Get(':period/lock-preview')
  lockPreview(@Param('period') period: string) {
    return this.periods.lockPreview(period);
  }

  @Post(':period/lock-commit')
  lockCommit(
    @Param('period') period: string,
    @Body() dto: PeriodLockDto,
    @Auth() auth: AuthContext,
  ) {
    return this.periods.lockCommit(period, dto, auth.email);
  }

  @Get(':period/lock-commands/:key')
  lockStatus(@Param('period') period: string, @Param('key') key: string) {
    return this.periods.lockStatus(period, key);
  }

  @Post(':period/unlock')
  unlock(
    @Param('period') period: string,
    @Body() dto: PeriodNoteDto,
    @Auth() auth: AuthContext,
  ) {
    return this.periods.unlock(period, auth.email, dto.reason ?? dto.note);
  }
}
