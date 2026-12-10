import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import {
  CategoryImageQueryDto,
  CategoryResponseDto,
  ChangeCategoryStatusDto,
  CreateCategoryDto,
  ListCategoriesQueryDto,
  ReorderCategoriesDto,
  UpdateCategoryDto,
} from '../application/dtos/catalog.dtos';
import {
  ChangeCategoryStatusUseCase,
  CreateCategoryUseCase,
  GetCategoryImageUseCase,
  ListCategoriesUseCase,
  MAX_CATEGORY_IMAGE_BYTES,
  ReorderCategoriesUseCase,
  ReplaceCategoryImageUseCase,
  UpdateCategoryUseCase,
} from '../application/use-cases/category.use-cases';

/** Limite um pouco acima de 2 MB para o caso de uso devolver uma mensagem clara (422). */
const imageUpload = FileInterceptor('image', { limits: { fileSize: MAX_CATEGORY_IMAGE_BYTES + 1, files: 1 } });

@ApiTags('categories')
@ApiBearerAuth()
@Controller({ path: 'categories', version: '1' })
export class CategoriesController {
  constructor(
    private readonly listUc: ListCategoriesUseCase,
    private readonly createUc: CreateCategoryUseCase,
    private readonly updateUc: UpdateCategoryUseCase,
    private readonly imageUc: ReplaceCategoryImageUseCase,
    private readonly statusUc: ChangeCategoryStatusUseCase,
    private readonly reorderUc: ReorderCategoriesUseCase,
    private readonly getImageUc: GetCategoryImageUseCase,
  ) {}

  @Get()
  @ApiOperation({ summary: 'UC-S04 — Listar categorias (faixa circular e filtros)' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListCategoriesQueryDto): Promise<CategoryResponseDto[]> {
    return this.listUc.execute(actor, query.status);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(imageUpload)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        code: { type: 'string' },
        description: { type: 'string' },
        parentId: { type: 'string', format: 'uuid' },
        sortOrder: { type: 'integer' },
        image: { type: 'string', format: 'binary', description: 'JPG/PNG/WebP, ≥200×200, ≤2 MB' },
      },
    },
  })
  @ApiOperation({ summary: 'UC-S04 — Criar categoria (imagem obrigatória no 1.º nível)' })
  create(
    @CurrentUser() actor: AuthContext,
    @Body() dto: CreateCategoryDto,
    @UploadedFile() image?: Express.Multer.File,
  ): Promise<CategoryResponseDto> {
    return this.createUc.execute(actor, dto, image);
  }

  @Patch('order')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'UC-S04 A4 — Reordenar categorias' })
  reorder(@CurrentUser() actor: AuthContext, @Body() dto: ReorderCategoriesDto): Promise<void> {
    return this.reorderUc.execute(actor, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'UC-S04 A1 — Editar categoria' })
  update(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryResponseDto> {
    return this.updateUc.execute(actor, id, dto);
  }

  @Put(':id/image')
  @UseInterceptors(imageUpload)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { image: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'UC-S04 A2 — Substituir imagem' })
  replaceImage(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() image?: Express.Multer.File,
  ): Promise<CategoryResponseDto> {
    return this.imageUc.execute(actor, id, image);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'UC-S04 A3 — Desativar (movendo produtos) / reativar' })
  status(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeCategoryStatusDto,
  ): Promise<CategoryResponseDto> {
    return this.statusUc.execute(actor, id, dto);
  }

  @Get(':id/image')
  @Header('Cache-Control', 'private, max-age=86400')
  @ApiOperation({ summary: 'Imagem da categoria (sm 96px, md 192px, original)' })
  async image(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CategoryImageQueryDto,
  ): Promise<StreamableFile> {
    const { data, contentType } = await this.getImageUc.execute(actor, id, query.size ?? 'md');
    return new StreamableFile(data, { type: contentType, length: data.length });
  }
}
