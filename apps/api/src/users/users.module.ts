import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { SignUpService } from './sign-up.service';
import { UsersService } from './users.service';

@Module({
  controllers: [UsersController],
  providers: [UsersService, SignUpService],
  exports: [UsersService],
})
export class UsersModule {}
