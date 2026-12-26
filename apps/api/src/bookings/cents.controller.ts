import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { CentsService } from './cents.service';
import { RoundingDifferenceDto, WholeCentsDto } from './dto';

/** Stands before BookingsController in the module: `:id` would match first. */
@Controller('v1/bookings')
export class CentsController {
  constructor(private readonly cents: CentsService) {}

  /** Drafts with fractions of a cent and the amounts they would get. */
  @Get('whole-cents')
  wholeCents() {
    return this.cents.wholeCents();
  }

  @Post('whole-cents')
  @HttpCode(200)
  applyWholeCents(@Body() dto: WholeCentsDto, @Auth() auth: AuthContext) {
    return this.cents.applyWholeCents(dto.expected_fingerprint, auth.email);
  }

  /** Fractions of a cent in posted bookings, cleared in an open month. */
  @Get('rounding-difference')
  roundingDifference(@Query('period') period?: string) {
    return this.cents.roundingDifference(period ?? '');
  }

  @Post('rounding-difference')
  @HttpCode(201)
  bookRoundingDifference(
    @Body() dto: RoundingDifferenceDto,
    @Auth() auth: AuthContext,
  ) {
    return this.cents.bookRoundingDifference(dto, auth.email);
  }
}
