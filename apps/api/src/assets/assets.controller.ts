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
import {
  IsDefined,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  AssetsService,
  type AssetDto,
  type ScheduleDto,
} from './assets.service';

export class CreateAssetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  category_id?: string;

  @IsString()
  @IsNotEmpty()
  acquired_at!: string;

  @IsDefined()
  cost_eur!: string | number;

  @IsString()
  @IsNotEmpty()
  method!: string;

  @IsOptional()
  useful_life_years?: number | string;

  @IsOptional()
  @IsString()
  parent_id?: string;

  @IsOptional()
  @IsString()
  booking_id?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateAssetDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  category_id?: string;

  @IsOptional()
  @IsString()
  acquired_at?: string;

  @IsOptional()
  cost_eur?: string | number;

  @IsOptional()
  @IsString()
  method?: string;

  @IsOptional()
  useful_life_years?: number | string;

  @IsOptional()
  @IsString()
  parent_id?: string;

  @IsOptional()
  @IsString()
  booking_id?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

@Controller('v1/assets')
export class AssetsController {
  constructor(private readonly service: AssetsService) {}

  @Get()
  list(
    @Query('method') method?: string,
    @Query('parent_id') parentId?: string,
  ): Promise<{ assets: AssetDto[] }> {
    return this.service.list({ method, parent_id: parentId });
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateAssetDto): Promise<AssetDto> {
    return this.service.create(dto);
  }

  @Get(':id/schedule')
  schedule(@Param('id') id: string): Promise<{ schedule: ScheduleDto[] }> {
    return this.service.schedule(id);
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<AssetDto & { schedule: ScheduleDto[] }> {
    return this.service.get(id);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateAssetDto): Promise<AssetDto> {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string): Promise<{ ok: boolean }> {
    return this.service.remove(id);
  }
}
