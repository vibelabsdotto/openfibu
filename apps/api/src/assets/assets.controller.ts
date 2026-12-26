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
  IsArray,
  IsBoolean,
  IsDefined,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  AssetsService,
  type AssetDto,
  type ScheduleDto,
} from './assets.service';

export class CreateAssetDto {
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expected_fingerprint?: string;

  @IsOptional()
  declining_rate_pct?: number | string;

  @IsBoolean()
  movable_asset!: boolean;

  @IsOptional()
  @IsBoolean()
  independently_usable?: boolean;

  @IsString()
  fixed_asset_coa_id!: string;

  @IsString()
  depreciation_coa_id!: string;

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
  @IsArray()
  @IsString({ each: true })
  extra_booking_ids?: string[];

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateAssetDto {
  @IsOptional()
  declining_rate_pct?: number | string;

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

export class DisposeAssetDto {
  @IsString()
  disposed_at!: string;

  @IsString()
  kind!: string;

  @IsString()
  @MaxLength(2000)
  reason!: string;

  @IsString()
  document_id!: string;

  @IsString()
  residual_coa_id!: string;

  @IsOptional()
  @IsString()
  sale_invoice_id?: string;

  @IsOptional()
  @IsString()
  sale_revenue_booking_id?: string;
}

export class RunDepreciationDto {
  @IsInt()
  year!: number;
}

@Controller('v1/assets')
export class AssetsController {
  constructor(private readonly service: AssetsService) {}

  @Get()
  list(
    @Query('method') method?: string,
    @Query('parent_id') parentId?: string,
    @Query('archived') archived?: string,
  ) {
    return this.service.list({ method, parent_id: parentId, archived });
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateAssetDto): Promise<AssetDto> {
    return this.service.create(dto);
  }

  @Get('register')
  register(@Query() query: Record<string, unknown>) {
    return this.service.register(query);
  }

  @Get('acquisitions')
  acquisitions(@Query() query: Record<string, unknown>) {
    return this.service.acquisitions(query);
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: CreateAssetDto) {
    return this.service.preview(dto);
  }

  @Get(':id/schedule')
  schedule(@Param('id') id: string): Promise<{ schedule: ScheduleDto[] }> {
    return this.service.schedule(id);
  }

  @Post(':id/disposal')
  @HttpCode(201)
  dispose(@Param('id') id: string, @Body() dto: DisposeAssetDto) {
    return this.service.dispose(id, dto);
  }

  @Post(':id/depreciations')
  @HttpCode(200)
  runDepreciation(@Param('id') id: string, @Body() dto: RunDepreciationDto) {
    return this.service.runDepreciation(id, dto.year);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Put(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateAssetDto,
  ): Promise<AssetDto> {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.service.remove(id);
  }
}
