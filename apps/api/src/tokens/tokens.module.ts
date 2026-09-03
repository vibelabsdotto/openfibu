import { Module } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { TokensController } from './tokens.controller';

// NOTE: AppModule wires TokensController directly (like the reference
// implementation) so AuthService exists exactly once. Import this module
// instead once AuthService moves into a shared AuthModule.
@Module({
  controllers: [TokensController],
  providers: [AuthService],
})
export class TokensModule {}
