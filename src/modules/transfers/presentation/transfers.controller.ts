import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import {
  ApproveTransferDto,
  BulkApproveDto,
  ListTransfersQueryDto,
  ReasonDto,
  ReceiveTransferDto,
  ResolveDiscrepancyDto,
  SaveTransferDto,
  ShipTransferDto,
  TransferProductsQueryDto,
} from '../application/dtos/transfer.dtos';
import { SaveTransferUseCase, TransferWorkflowUseCases } from '../application/use-cases/transfer-command.use-cases';
import {
  GetTransferUseCase,
  ListTransfersUseCase,
  TransferPointsUseCase,
  TransferProductsUseCase,
} from '../application/use-cases/transfer-query.use-cases';

@ApiTags('transfers')
@ApiBearerAuth()
@Controller({ path: 'transfers', version: '1' })
export class TransfersController {
  constructor(
    private readonly listUc: ListTransfersUseCase,
    private readonly getUc: GetTransferUseCase,
    private readonly pointsUc: TransferPointsUseCase,
    private readonly productsUc: TransferProductsUseCase,
    private readonly saveUc: SaveTransferUseCase,
    private readonly workflow: TransferWorkflowUseCases,
  ) {}

  @Get()
  @ApiOperation({ summary: 'UC-T01 — Consultar remessas (indicadores, separadores, filtros)' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListTransfersQueryDto) {
    return this.listUc.execute(actor, query);
  }

  @Get('points')
  @ApiOperation({ summary: 'UC-T02 2.1/2.2 — Pontos de origem e destino disponíveis' })
  points(@CurrentUser() actor: AuthContext) {
    return this.pointsUc.execute(actor);
  }

  @Get('products')
  @ApiOperation({ summary: 'UC-T02 3 — Pesquisa de produtos com stock na origem e no destino' })
  products(@CurrentUser() actor: AuthContext, @Query() query: TransferProductsQueryDto) {
    return this.productsUc.execute(actor, query);
  }

  @Post('bulk-approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T03 A4 — Aprovação em massa' })
  bulkApprove(@CurrentUser() actor: AuthContext, @Body() dto: BulkApproveDto) {
    return this.workflow.bulkApprove(actor, dto.ids);
  }

  @Get(':id')
  @ApiOperation({ summary: 'UC-T01 A1 — Detalhe da remessa' })
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.getUc.execute(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-T02 — Criar remessa (rascunho ou submeter)' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: SaveTransferDto) {
    return this.saveUc.execute(actor, dto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'UC-T02 A4 — Editar rascunho' })
  update(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveTransferDto) {
    return this.saveUc.execute(actor, dto, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'UC-T02 A6 — Eliminar rascunho nunca submetido' })
  async remove(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.workflow.delete(actor, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T02 7 — Submeter' })
  async submit(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { status: await this.workflow.submit(actor, id) };
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T02 A4 — Retirar para rascunho' })
  async withdraw(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.workflow.withdraw(actor, id);
    return { status: 'DRAFT' };
  }

  @Post(':id/duplicate')
  @ApiOperation({ summary: 'UC-T02 A3 — Duplicar para novo rascunho' })
  duplicate(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.workflow.duplicate(actor, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T03 — Aprovar (com ajuste de quantidades)' })
  async approve(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveTransferDto) {
    return { status: await this.workflow.approve(actor, id, dto) };
  }

  @Post(':id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T03 A1 — Rejeitar (motivo obrigatório)' })
  async reject(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    await this.workflow.reject(actor, id, dto.reason);
    return { status: 'REJECTED' };
  }

  @Post(':id/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T03 A3 — Aceitação da UN de destino' })
  async accept(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.workflow.accept(actor, id);
    return { status: 'APPROVED' };
  }

  @Post(':id/decline')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T03 A3.3 — Recusa da UN de destino' })
  async decline(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    await this.workflow.decline(actor, id, dto.reason);
    return { status: 'REJECTED' };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T07 — Cancelar (liberta reservas)' })
  async cancel(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    await this.workflow.cancel(actor, id, dto.reason);
    return { status: 'CANCELLED' };
  }

  @Post(':id/ship')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T04 — Expedir (FEFO, transporte, saldo)' })
  ship(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ShipTransferDto) {
    return this.workflow.ship(actor, id, dto);
  }

  @Post(':id/receive')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T05 — Guardar conferência ou confirmar receção' })
  receive(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReceiveTransferDto) {
    return this.workflow.receive(actor, id, dto);
  }

  @Post(':id/refuse')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T05 A4 — Recusar remessa (cria retorno em trânsito)' })
  refuse(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.workflow.refuse(actor, id, dto.reason);
  }

  @Post(':id/discrepancies/:discrepancyId/resolve')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T06 — Resolver divergência' })
  resolve(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('discrepancyId', ParseUUIDPipe) discrepancyId: string,
    @Body() dto: ResolveDiscrepancyDto,
  ) {
    return this.workflow.resolveDiscrepancy(actor, id, discrepancyId, dto);
  }

  @Post(':id/discrepancies/:discrepancyId/dispute')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T06 A1 — Contestar divergência (arbitragem)' })
  async dispute(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('discrepancyId', ParseUUIDPipe) discrepancyId: string,
    @Body() dto: ReasonDto,
  ) {
    await this.workflow.disputeDiscrepancy(actor, id, discrepancyId, dto.reason);
    return { status: 'DISPUTED' };
  }

  @Post(':id/guide-prints')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T04 7.5 / A3 — Registar impressão da Guia de Remessa' })
  printGuide(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.workflow.printGuide(actor, id);
  }
}
