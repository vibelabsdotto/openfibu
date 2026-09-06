import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { Auth, Public } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { AcceptInvitationDto, InviteUserDto, UpdateUserDto } from './dto';
import { UsersService } from './users.service';

@Controller('v1/users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(@Auth() auth: AuthContext) {
    return this.users.list(auth);
  }

  @Post('invite')
  invite(@Body() dto: InviteUserDto, @Auth() auth: AuthContext) {
    return this.users.invite(auth, dto.email, dto.role);
  }

  @Public()
  @Post('accept-invitation')
  accept(@Body() dto: AcceptInvitationDto) {
    return this.users.acceptInvitation(dto.token, dto.password);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @Auth() auth: AuthContext,
  ) {
    return this.users.update(auth, id, dto);
  }
}
