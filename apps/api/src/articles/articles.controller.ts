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
import { ArticlesService } from './articles.service';
import { CreateArticleDto, UpdateArticleDto } from './dto';

@Controller('v1/articles')
export class ArticlesController {
  constructor(private readonly articles: ArticlesService) {}

  @Get()
  list(@Query('active') active?: string, @Query('archived') archived?: string) {
    return this.articles.list({ active, archived });
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateArticleDto) {
    return this.articles.create(dto);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.articles.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateArticleDto) {
    return this.articles.update(id, dto);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.articles.remove(id);
  }
}
