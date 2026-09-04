import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Auth } from '../auth/auth.decorator';
import { AuthService, type TokenMeta } from '../auth/auth.service';
import type { AuthContext } from '../auth/auth.types';

export class CreateTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;
}

// Auth comes from the global APP_GUARD (CONTRACT §3) — no controller guard.
@Controller('v1/tokens')
export class TokensController {
  constructor(private readonly auth: AuthService) {}

  @Post()
  @HttpCode(201)
  async create(
    @Auth() auth: AuthContext,
    @Body() dto: CreateTokenDto,
  ): Promise<{ id: string; token: string; prefix: string }> {
    // Plaintext token is returned exactly once — only the hash is stored.
    return this.auth.createToken(auth.email, dto.name, auth.tenantId);
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<{ tokens: TokenMeta[] }> {
    // Owner: alle (mit Inhaber); Mitglieder: nur eigene (P1-15).
    return { tokens: await this.auth.listTokens(auth) };
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(
    @Param('id') id: string,
    @Auth() auth: AuthContext,
  ): Promise<{ ok: boolean }> {
    if (!(await this.auth.revokeToken(id, auth))) {
      throw new NotFoundException('not_found');
    }
    return { ok: true };
  }
}
