import { Controller, Get } from '@nestjs/common';
import { StatsService } from './stats.service';

// Auth comes from the global APP_GUARD (CONTRACT §3) — no controller guard.
@Controller('v1/stats')
export class StatsController {
  constructor(private readonly statsService: StatsService) {}

  @Get()
  get() {
    return this.statsService.stats();
  }
}
