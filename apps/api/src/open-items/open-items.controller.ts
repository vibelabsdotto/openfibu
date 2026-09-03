import { Controller, Get } from '@nestjs/common';
import { OpenItemsService } from './open-items.service';

@Controller('v1/open-items')
export class OpenItemsController {
  constructor(private readonly openItems: OpenItemsService) {}

  @Get()
  list() {
    return this.openItems.list();
  }
}
