import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Auth } from '../auth/auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { InvoiceTemplatesService } from './invoice-templates.service';
import {
  CreateInvoiceTemplateDto,
  UpdateInvoiceTemplateDto,
  CreateTemplateDraftDto,
} from './invoice-templates.dto';
@Controller('v1/invoice-templates')
export class InvoiceTemplatesController {
  constructor(private readonly templates: InvoiceTemplatesService) {}
  @Get() list(@Query() query: Record<string, string | undefined>) {
    return this.templates.list(query);
  }
  @Get(':id') get(@Param('id') id: string) {
    return this.templates.get(id);
  }
  @Post() create(
    @Body() dto: CreateInvoiceTemplateDto,
    @Auth() auth: AuthContext,
  ) {
    return this.templates.create(dto, auth.email);
  }
  @Delete(':id')
  delete(@Param('id') id: string, @Auth() auth: AuthContext) {
    return this.templates.remove(id, auth.email);
  }

  @Put(':id') update(
    @Param('id') id: string,
    @Body() dto: UpdateInvoiceTemplateDto,
    @Auth() auth: AuthContext,
  ) {
    return this.templates.update(id, dto, auth.email);
  }
  @Get(':id/drafts') drafts(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.templates.drafts(id, query);
  }
  @Post(':id/drafts') createDraft(
    @Param('id') id: string,
    @Body() dto: CreateTemplateDraftDto,
    @Auth() auth: AuthContext,
  ) {
    return this.templates.createDraft(id, dto, auth.email);
  }
}
