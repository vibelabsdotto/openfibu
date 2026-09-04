import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { PeriodNoteDto } from './dto';
import { PeriodsService } from './periods.service';

@Controller('v1/periods')
export class PeriodsController {
  constructor(private readonly periods: PeriodsService) {}

  @Get()
  list() {
    return this.periods.list();
  }

  @Post(':period/lock')
  lock(
    @Param('period') period: string,
    @Body() dto: PeriodNoteDto,
    @Auth() auth: AuthContext,
  ) {
    return this.periods.lock(period, auth.email, dto.note);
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
