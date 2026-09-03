import { Controller, Get, Param } from '@nestjs/common';
import {
  AssetCategoriesService,
  type AssetCategoryDto,
} from './asset-categories.service';

@Controller('v1/asset-categories')
export class AssetCategoriesController {
  constructor(private readonly service: AssetCategoriesService) {}

  @Get()
  list(): Promise<{ categories: AssetCategoryDto[] }> {
    return this.service.list();
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<AssetCategoryDto> {
    return this.service.get(id);
  }
}
