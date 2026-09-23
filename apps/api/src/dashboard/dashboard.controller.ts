import { Controller, Get, Query } from '@nestjs/common';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { DashboardService } from './dashboard.service';

export class DashboardQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}$/)
  year?: string;

  @IsOptional()
  @IsString()
  account_id?: string;

  @IsOptional()
  @IsIn(['bank', 'journal'])
  basis?: 'bank' | 'journal';

  @IsOptional()
  @IsIn(['true', 'false'])
  include_drafts?: 'true' | 'false';
}

// Auth comes from the global APP_GUARD (CONTRACT §3) — no controller guard.
@Controller('v1/dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  async get(@Query() query: DashboardQueryDto) {
    const year = query.year ? Number(query.year) : new Date().getFullYear();
    return this.dashboard.getDashboard(
      year,
      query.account_id,
      query.basis,
      query.include_drafts === 'true',
    );
  }
}
