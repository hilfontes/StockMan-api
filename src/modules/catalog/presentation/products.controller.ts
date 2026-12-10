import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Paginated } from '@/shared/application/dtos/pagination.dto';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { ProductListRow, UnitOfMeasureRow } from '../domain/catalog-repository.interfaces';
import {
  ChangeProductStatusDto,
  CreateProductDto,
  CreateUnitOfMeasureDto,
  ListProductsQueryDto,
  ProductResponseDto,
  UpdateProductDto,
} from '../application/dtos/catalog.dtos';
import {
  ChangeProductStatusUseCase,
  CreateProductUseCase,
  CreateUnitOfMeasureUseCase,
  GetProductUseCase,
  ListProductsUseCase,
  ListUnitsOfMeasureUseCase,
  UpdateProductUseCase,
} from '../application/use-cases/product.use-cases';
import { MAX_IMPORT_BYTES } from '../application/import/product-import.columns';
import {
  ImportOutcome,
  ImportPreview,
  ImportProductsUseCase,
  PreviewProductImportUseCase,
  ProductImportTemplateUseCase,
} from '../application/import/product-import.use-cases';

const importUpload = FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES + 1, files: 1 } });

@ApiTags('products')
@ApiBearerAuth()
@Controller({ path: 'products', version: '1' })
export class ProductsController {
  constructor(
    private readonly listUc: ListProductsUseCase,
    private readonly getUc: GetProductUseCase,
    private readonly createUc: CreateProductUseCase,
    private readonly updateUc: UpdateProductUseCase,
    private readonly statusUc: ChangeProductStatusUseCase,
    private readonly templateUc: ProductImportTemplateUseCase,
    private readonly previewUc: PreviewProductImportUseCase,
    private readonly importUc: ImportProductsUseCase,
  ) {}

  @Get('import/template')
  @ApiOperation({ summary: 'UC-S05 A3 — Modelo Excel de importação (withProducts=true inclui os produtos atuais)' })
  @ApiQuery({ name: 'withProducts', required: false, type: Boolean })
  async importTemplate(
    @CurrentUser() actor: AuthContext,
    @Query('withProducts') withProducts: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.templateUc.execute(actor, withProducts === 'true' || withProducts === '1');
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(file.data, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      length: file.data.length,
      disposition: `attachment; filename="${file.fileName}"`,
    });
  }

  @Post('import/preview')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(importUpload)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'UC-S05 A3 — Pré-visualizar a importação (.xlsx ou .csv, campo file); nada é gravado' })
  previewImport(@CurrentUser() actor: AuthContext, @UploadedFile() file?: Express.Multer.File): Promise<ImportPreview> {
    return this.previewUc.execute(actor, file);
  }

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(importUpload)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'UC-S05 A3 — Importar as linhas válidas do ficheiro (cria e atualiza produtos)' })
  importProducts(@CurrentUser() actor: AuthContext, @UploadedFile() file?: Express.Multer.File): Promise<ImportOutcome> {
    return this.importUc.execute(actor, file);
  }

  @Get()
  @ApiOperation({ summary: 'UC-S05 — Catálogo de produtos' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListProductsQueryDto): Promise<Paginated<ProductListRow>> {
    return this.listUc.execute(actor, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'UC-S05 — Criar produto' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateProductDto): Promise<ProductResponseDto> {
    return this.createUc.execute(actor, dto);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<ProductResponseDto> {
    return this.getUc.execute(actor, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'UC-S05 A1 — Editar produto' })
  update(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ): Promise<ProductResponseDto> {
    return this.updateUc.execute(actor, id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'UC-S05 A2 — Desativar / reativar produto' })
  status(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeProductStatusDto,
  ): Promise<ProductResponseDto> {
    return this.statusUc.execute(actor, id, dto.status);
  }
}

@ApiTags('units-of-measure')
@ApiBearerAuth()
@Controller({ path: 'units-of-measure', version: '1' })
export class UnitsOfMeasureController {
  constructor(
    private readonly listUc: ListUnitsOfMeasureUseCase,
    private readonly createUc: CreateUnitOfMeasureUseCase,
  ) {}

  @Get()
  list(@CurrentUser() actor: AuthContext): Promise<UnitOfMeasureRow[]> {
    return this.listUc.execute(actor);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateUnitOfMeasureDto): Promise<UnitOfMeasureRow> {
    return this.createUc.execute(actor, dto);
  }
}
