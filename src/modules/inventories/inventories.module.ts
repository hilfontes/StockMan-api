import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import {
  AddLineDto,
  CloseCountDto,
  CommentDto,
  CountersQueryDto,
  InventoryProductsQueryDto,
  InventoryReasonDto,
  ListInventoriesQueryDto,
  RecountDto,
  RegularizeDto,
  SaveCountsDto,
  SaveInventoryDto,
} from './application/inventory.dtos';
import { InventoryUseCases } from './application/inventory.use-cases';
import { INVENTORY_REPOSITORY } from './domain/inventory-repository.interface';
import { InventoryPrismaRepository } from './infrastructure/inventory.prisma-repository';

@ApiTags('inventories')
@ApiBearerAuth()
@Controller({ path: 'inventories', version: '1' })
export class InventoriesController {
  constructor(private readonly uc: InventoryUseCases) {}

  @Get()
  @ApiOperation({ summary: 'UC-S08 — Listar inventários (indicadores, separadores, filtros)' })
  list(@CurrentUser() actor: AuthContext, @Query() q: ListInventoriesQueryDto) {
    return this.uc.list(actor, q);
  }

  @Get('counters')
  @ApiOperation({ summary: 'UC-S08 2.6 — Contadores elegíveis para um ponto de stock' })
  counters(@CurrentUser() actor: AuthContext, @Query() q: CountersQueryDto) {
    return this.uc.counters(actor, q.stockPointId);
  }

  @Get('products')
  @ApiOperation({ summary: 'UC-S08 2.2 — Produtos ativos por id (pré-preenchimento da lista)' })
  products(@CurrentUser() actor: AuthContext, @Query() q: InventoryProductsQueryDto) {
    return this.uc.products(actor, q.ids);
  }

  @Get(':id')
  @ApiOperation({ summary: 'UC-S08 — Detalhe (linhas, apuramento, ações, histórico)' })
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.get(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-S08 1–3 — Novo inventário (rascunho com as linhas a contar)' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: SaveInventoryDto) {
    return this.uc.save(actor, dto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'UC-S08 — Editar rascunho (regenera as linhas)' })
  update(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveInventoryDto) {
    return this.uc.save(actor, dto, id);
  }

  @Post(':id/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S08 4 — Iniciar contagem (snapshot e bloqueio)' })
  start(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.start(actor, id);
  }

  @Put(':id/counts')
  @ApiOperation({ summary: 'UC-S08 5 — Guardar quantidades contadas (lote)' })
  saveCounts(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveCountsDto) {
    return this.uc.saveCounts(actor, id, dto);
  }

  @Post(':id/lines')
  @ApiOperation({ summary: 'UC-S08 5.3 — Adicionar produto não previsto' })
  addLine(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddLineDto) {
    return this.uc.addLine(actor, id, dto);
  }

  @Post(':id/close-count')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S08 6 / A1 — Concluir contagem (passa a Em Revisão)' })
  closeCount(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseCountDto) {
    return this.uc.closeCount(actor, id, dto.uncountedPolicy ?? 'KEEP_SYSTEM');
  }

  @Post(':id/recount')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S08 8 — Pedir recontagem das linhas selecionadas' })
  recount(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RecountDto) {
    return this.uc.recount(actor, id, dto.lineIds);
  }

  @Post(':id/regularize')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S08 9–11 — Regularizar (ou pedir aprovação acima do limite — A2)' })
  regularize(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RegularizeDto) {
    return this.uc.regularize(actor, id, dto);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S08 A2 — Aprovar regularização (Admin UN; quem contou não aprova)' })
  approve(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.approve(actor, id);
  }

  @Post(':id/return')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S08 A2 — Devolver com comentário (volta a Em Revisão)' })
  returnToReview(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CommentDto) {
    return this.uc.returnToReview(actor, id, dto.comment);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S08 A3 — Cancelar inventário (motivo obrigatório)' })
  cancel(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: InventoryReasonDto) {
    return this.uc.cancel(actor, id, dto.reason);
  }
}

/** UC-S08 — Inventário (contagem física e regularização). */
@Module({
  controllers: [InventoriesController],
  providers: [InventoryUseCases, { provide: INVENTORY_REPOSITORY, useClass: InventoryPrismaRepository }],
})
export class InventoriesModule {}
