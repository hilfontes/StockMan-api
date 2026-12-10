import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { AdjustmentProductsQueryDto, AdjustmentReasonDto, ListAdjustmentsQueryDto, SaveAdjustmentDto } from './application/adjustment.dtos';
import { AdjustmentUseCases } from './application/adjustment.use-cases';
import { ADJUSTMENT_REPOSITORY } from './domain/adjustment-repository.interface';
import { AdjustmentPrismaRepository } from './infrastructure/adjustment.prisma-repository';

@ApiTags('adjustments')
@ApiBearerAuth()
@Controller({ path: 'adjustments', version: '1' })
export class AdjustmentsController {
  constructor(private readonly uc: AdjustmentUseCases) {}

  @Get()
  @ApiOperation({ summary: 'UC-S09 — Listar ajustes (indicadores, separadores, filtros)' })
  list(@CurrentUser() actor: AuthContext, @Query() q: ListAdjustmentsQueryDto) {
    return this.uc.list(actor, q);
  }

  @Get('points')
  @ApiOperation({ summary: 'UC-S09 2.1 — Pontos de stock disponíveis (com limite de auto-aprovação da UN)' })
  points(@CurrentUser() actor: AuthContext) {
    return this.uc.points(actor);
  }

  @Get('products')
  @ApiOperation({ summary: 'UC-S09 3–4 — Produtos com stock disponível e lotes no ponto (pesquisa ou pré-preenchimento)' })
  products(@CurrentUser() actor: AuthContext, @Query() q: AdjustmentProductsQueryDto) {
    return this.uc.products(actor, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'UC-S09 — Detalhe do ajuste' })
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.get(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-S09 1–4 — Criar ajuste (rascunho ou submeter)' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: SaveAdjustmentDto) {
    return this.uc.save(actor, dto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'UC-S09 — Editar rascunho' })
  update(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveAdjustmentDto) {
    return this.uc.save(actor, dto, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'UC-S09 — Eliminar rascunho' })
  async remove(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.uc.delete(actor, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S09 5–6 — Submeter (número AJS; auto-aprovação abaixo do limite da UN)' })
  submit(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.submit(actor, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S09 7 / A2 — Aprovar e aplicar ao stock (criador ≠ aprovador)' })
  approve(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.approve(actor, id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S09 A1 — Rejeitar (motivo obrigatório)' })
  async reject(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdjustmentReasonDto) {
    await this.uc.reject(actor, id, dto.reason);
    return { status: 'REJECTED' };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S09 — Cancelar (rascunho ou por aprovar)' })
  async cancel(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdjustmentReasonDto) {
    await this.uc.cancel(actor, id, dto.reason);
    return { status: 'CANCELLED' };
  }
}

/** UC-S09 — Ajustes e Quebras. */
@Module({
  controllers: [AdjustmentsController],
  providers: [AdjustmentUseCases, { provide: ADJUSTMENT_REPOSITORY, useClass: AdjustmentPrismaRepository }],
})
export class AdjustmentsModule {}
