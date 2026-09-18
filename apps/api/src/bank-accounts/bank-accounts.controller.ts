import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { BankAccountsService } from './bank-accounts.service';
import { CreateBankAccountDto, UpdateBankAccountDto } from './dto';

@Controller('v1/bank-accounts')
export class BankAccountsController {
  constructor(private readonly accounts: BankAccountsService) {}

  @Get()
  list(@Query('archived') archived?: string) {
    return this.accounts.list({ archived });
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateBankAccountDto) {
    return this.accounts.create(dto);
  }

  @Get(':id/history')
  history(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.accounts.history(id, { page, limit });
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.accounts.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateBankAccountDto) {
    return this.accounts.update(id, dto);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.accounts.remove(id);
  }
}
