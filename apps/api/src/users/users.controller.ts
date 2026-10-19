import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { Auth, Public } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import {
  AcceptInvitationDto,
  InviteUserDto,
  PublicAccountDto,
  RegistrationPolicyDto,
  UpdateUserDto,
} from './dto';
import { UsersService } from './users.service';

@Controller('v1/users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Public()
  @Get('status')
  status() {
    return this.users.publicStatus();
  }

  @Public()
  @Post('bootstrap')
  bootstrap(@Body() dto: PublicAccountDto) {
    return this.users.bootstrap(dto);
  }

  @Public()
  @Post('register')
  register(@Body() dto: PublicAccountDto) {
    return this.users.register(dto);
  }

  // Declared before @Patch(':id') so the literal path is matched first.
  @Patch('registration')
  setRegistration(
    @Body() dto: RegistrationPolicyDto,
    @Auth() auth: AuthContext,
  ) {
    return this.users.setRegistrationOpen(auth, dto.registrationOpen);
  }

  @Get()
  list(@Auth() auth: AuthContext) {
    return this.users.list(auth);
  }

  @Post('invite')
  invite(@Body() dto: InviteUserDto, @Auth() auth: AuthContext) {
    return this.users.invite(auth, dto.email, dto.role);
  }

  @Get('invitations')
  invitations(@Auth() auth: AuthContext) {
    return this.users.listInvitations(auth);
  }

  @Delete('invitations/:id')
  revokeInvitation(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.users.revokeInvitation(auth, id);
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
