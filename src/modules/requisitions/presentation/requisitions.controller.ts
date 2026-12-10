import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import {
  CloseBalanceDto,
  DuplicateRequisitionDto,
  FulfilRequisitionDto,
  ListRequisitionsQueryDto,
  RedirectRequisitionDto,
  RequisitionCountsQueryDto,
  RequisitionProductsQueryDto,
  RequisitionReasonDto,
  SaveRequisitionDto,
} from '../application/requisition.dtos';
import { RequisitionWorkflowUseCases, SaveRequisitionUseCase } from '../application/requisition-command.use-cases';
import {
  GetRequisitionUseCase,
  ListRequisitionsUseCase,
  RequisitionCountsUseCase,
  RequisitionPointsUseCase,
  RequisitionProductsUseCase,
} from '../application/requisition-query.use-cases';

@ApiTags('requisitions')
@ApiBearerAuth()
@Controller({ path: 'requisitions', version: '1' })
export class RequisitionsController {
  constructor(
    private readonly listUc: ListRequisitionsUseCase,
    private readonly countsUc: RequisitionCountsUseCase,
    private readonly getUc: GetRequisitionUseCase,
    private readonly pointsUc: RequisitionPointsUseCase,
    private readonly productsUc: RequisitionProductsUseCase,
    private readonly saveUc: SaveRequisitionUseCase,
    private readonly workflow: RequisitionWorkflowUseCases,
  ) {}

  @Get()
  @ApiOperation({ summary: 'UC-T09 — Listar requisições (minhas, a atender, todas)' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListRequisitionsQueryDto) {
    return this.listUc.execute(actor, query);
  }

  @Get('counts')
  @ApiOperation({ summary: 'Contador do menu — requisições por atender (00-visao-geral 4.2)' })
  counts(@CurrentUser() actor: AuthContext, @Query() query: RequisitionCountsQueryDto) {
    return this.countsUc.execute(actor, query);
  }

  @Get('points')
  @ApiOperation({ summary: 'UC-T09 2.1/2.2 — Pontos requisitantes e fornecedores' })
  points(@CurrentUser() actor: AuthContext) {
    return this.pointsUc.execute(actor);
  }

  @Get('products')
  @ApiOperation({ summary: 'UC-T09 2.2/3 — Produtos com disponibilidade no ponto fornecedor' })
  products(@CurrentUser() actor: AuthContext, @Query() query: RequisitionProductsQueryDto) {
    return this.productsUc.execute(actor, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'UC-T09 — Detalhe da requisição' })
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.getUc.execute(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-T09 1–4 — Criar requisição (rascunho ou submeter)' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: SaveRequisitionDto) {
    return this.saveUc.execute(actor, dto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'UC-T09 — Editar rascunho' })
  update(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveRequisitionDto) {
    return this.saveUc.execute(actor, dto, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'UC-T09 — Eliminar rascunho nunca submetido' })
  async remove(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.workflow.delete(actor, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T09 4 — Submeter (atribui o nº REQ)' })
  async submit(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { status: 'SUBMITTED', number: await this.workflow.submit(actor, id) };
  }

  @Post(':id/start-analysis')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T09 5 — Iniciar análise (ponto fornecedor)' })
  async startAnalysis(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.workflow.startAnalysis(actor, id);
    return { status: 'IN_ANALYSIS' };
  }

  @Post(':id/fulfil')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T09 5–7 / A3 — Atender (gera remessa Aprovada com stock reservado)' })
  fulfil(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FulfilRequisitionDto) {
    return this.workflow.fulfil(actor, id, dto);
  }

  @Post(':id/refuse')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T09 A1 — Recusar (motivo obrigatório)' })
  async refuse(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RequisitionReasonDto) {
    await this.workflow.refuse(actor, id, dto.reason);
    return { status: 'REFUSED' };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T09 — Cancelar (requisitante, antes do atendimento)' })
  async cancel(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RequisitionReasonDto) {
    await this.workflow.cancel(actor, id, dto.reason);
    return { status: 'CANCELLED' };
  }

  @Post(':id/close-balance')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T09 A3 — Fechar o saldo em aberto' })
  async closeBalance(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseBalanceDto) {
    await this.workflow.closeBalance(actor, id, dto.comment);
    return { status: 'PARTIALLY_FULFILLED' };
  }

  @Post(':id/redirect')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T09 A2 — Redirecionar o saldo para outro ponto fornecedor' })
  redirect(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RedirectRequisitionDto) {
    return this.workflow.redirect(actor, id, dto.supplyingStockPointId, dto.comment);
  }

  @Post(':id/duplicate')
  @ApiOperation({ summary: 'UC-T09 A1 — Duplicar para novo rascunho (opcionalmente com outro fornecedor)' })
  duplicate(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DuplicateRequisitionDto) {
    return this.workflow.duplicate(actor, id, dto.supplyingStockPointId);
  }
}
