import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FilingsAccessGuard } from '../filings/filings-access.guard';
import {
  CreatePartnerDto,
  ProfileQueryDto,
  SaveProfileDto,
  UpdatePartnerDto,
} from './dto';
import { LegalFormsService } from './legal-forms.service';

/** Catalogue, company profile and partners. Read: everyone, write: owner. */
@Controller('v1')
@UseGuards(FilingsAccessGuard)
export class LegalFormsController {
  constructor(private readonly service: LegalFormsService) {}

  @Get('legal-forms')
  catalogue() {
    return this.service.catalogue();
  }

  @Get('company-profile')
  profile(@Query() query: ProfileQueryDto) {
    return this.service.get(query.date);
  }

  @Put('company-profile')
  save(@Body() dto: SaveProfileDto) {
    return this.service.save(dto);
  }

  @Delete('company-profile/:id')
  removeProfile(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.removeProfile(id);
  }

  @Get('company-partners')
  partners() {
    return this.service.listPartners();
  }

  @Post('company-partners')
  @HttpCode(201)
  createPartner(@Body() dto: CreatePartnerDto) {
    return this.service.createPartner(dto);
  }

  @Patch('company-partners/:id')
  updatePartner(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePartnerDto,
  ) {
    return this.service.updatePartner(id, dto);
  }

  @Delete('company-partners/:id')
  removePartner(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.removePartner(id);
  }
}
