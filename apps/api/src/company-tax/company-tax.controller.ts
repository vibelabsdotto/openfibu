import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { FilingsAccessGuard } from '../filings/filings-access.guard';
import { CompanyTaxService } from './company-tax.service';
import { CompanyTaxQueryDto, ForecastQueryDto } from './dto';

/** Read-only tax position of the company. */
@Controller('v1/company-tax')
@UseGuards(FilingsAccessGuard)
export class CompanyTaxController {
  constructor(private readonly service: CompanyTaxService) {}

  @Get('vat')
  vat(@Query() query: CompanyTaxQueryDto) {
    return this.service.vat(query.date);
  }

  @Get('limits')
  limits(@Query() query: CompanyTaxQueryDto) {
    return this.service.limits(query.date);
  }

  @Get('forecast')
  forecast(@Query() query: ForecastQueryDto) {
    return this.service.forecast(query);
  }
}
