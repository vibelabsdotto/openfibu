import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { Matches } from 'class-validator';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { UpdatesService } from './updates.service';

/** The version the owner has seen and confirmed. */
export class StartUpdateDto {
  @Matches(/^\d+\.\d+\.\d+$/)
  version!: string;
}

@Controller('v1/updates')
export class UpdatesController {
  constructor(private readonly updates: UpdatesService) {}

  @Get()
  status() {
    return this.updates.status();
  }

  @Post('check')
  @HttpCode(200)
  check(@Auth() auth: AuthContext) {
    return this.updates.check(auth);
  }

  @Post()
  @HttpCode(202)
  start(@Body() dto: StartUpdateDto, @Auth() auth: AuthContext) {
    return this.updates.start(auth, dto.version);
  }
}
