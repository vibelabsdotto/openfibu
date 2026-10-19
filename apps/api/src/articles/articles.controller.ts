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
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ArticlesService } from './articles.service';
import { CreateArticleDto, UpdateArticleDto } from './dto';

@Controller('v1/articles')
export class ArticlesController {
  constructor(private readonly articles: ArticlesService) {}

  @Get()
  list(@Query('active') active?: string, @Query('archived') archived?: string) {
    return this.articles.list({ active, archived });
  }

  /** 201 for a new product, 200 for a replay of the same idempotency_key. */
  @Post()
  @HttpCode(201)
  async create(
    @Body() dto: CreateArticleDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const article = await this.articles.create(dto);
    if (article.replayed) res.status(200);
    return article;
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
