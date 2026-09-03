import { Controller, Get, Query } from '@nestjs/common';
import { IsOptional, IsString, Matches } from 'class-validator';
import { EuerService } from './euer.service';

export class EuerQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}$/)
  year?: string;
}

// Auth comes from the global APP_GUARD (CONTRACT §3) — no controller guard.
@Controller('v1/euer')
export class EuerController {
  constructor(private readonly euer: EuerService) {}

  @Get()
  async get(@Query() query: EuerQueryDto) {
    const year = query.year ? Number(query.year) : new Date().getFullYear();
    return this.euer.getEuer(year);
  }
}
