import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import {
  ApproveReturnDto,
  CreateTransferReturnDto,
  ListSupplierReturnsQueryDto,
  ResolveReturnDto,
  ReturnReasonDto,
  ReturnStockQueryDto,
  SaveSupplierReturnDto,
} from '../application/return.dtos';
import { SupplierReturnUseCases } from '../application/supplier-return.use-cases';
import { TransferReturnUseCases } from '../application/transfer-return.use-cases';

@ApiTags('returns')
@ApiBearerAuth()
@Controller({ path: 'returns', version: '1' })
export class ReturnsController {
  constructor(
    private readonly supplier: SupplierReturnUseCases,
    private readonly transfer: TransferReturnUseCases,
  ) {}

  // ─── Retorno ao ponto de origem (rotas estáticas antes de ":id") ───────────

  @Get('transfer-returns/source/:transferId')
  @ApiOperation({ summary: 'UC-T10 Retorno 1–2 — Linhas/lotes recebidos e quantidades devolvíveis' })
  transferSource(@CurrentUser() actor: AuthContext, @Param('transferId', ParseUUIDPipe) transferId: string) {
    return this.transfer.source(actor, transferId);
  }

  @Post('transfer-returns')
  @ApiOperation({ summary: 'UC-T10 Retorno 2–3 — Criar remessa de Retorno à origem' })
  createTransferReturn(@CurrentUser() actor: AuthContext, @Body() dto: CreateTransferReturnDto) {
    return this.transfer.create(actor, dto);
  }

  // ─── Devolução a fornecedor ────────────────────────────────────────────────

  @Get()
  @ApiOperation({ summary: 'UC-T10 — Listar devoluções a fornecedor (indicadores, separadores, filtros)' })
  list(@CurrentUser() actor: AuthContext, @Query() q: ListSupplierReturnsQueryDto) {
    return this.supplier.list(actor, q);
  }

  @Get('stock')
  @ApiOperation({ summary: 'UC-T10 3 — Stock disponível e lotes no ponto (formulário)' })
  stock(@CurrentUser() actor: AuthContext, @Query() q: ReturnStockQueryDto) {
    return this.supplier.stock(actor, q);
  }

  @Get('receipts/:receiptId')
  @ApiOperation({ summary: 'UC-T10 2 — Linhas da receção original com as quantidades devolvíveis' })
  @ApiQuery({ name: 'excludeReturnId', required: false })
  receiptSource(
    @CurrentUser() actor: AuthContext,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Query('excludeReturnId', new ParseUUIDPipe({ optional: true })) excludeReturnId?: string,
  ) {
    return this.supplier.receiptSource(actor, receiptId, excludeReturnId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'UC-T10 — Detalhe da devolução' })
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supplier.get(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-T10 1–3 — Nova devolução a fornecedor (rascunho; opcionalmente submeter)' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: SaveSupplierReturnDto) {
    return this.supplier.save(actor, dto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'UC-T10 — Editar rascunho' })
  update(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveSupplierReturnDto) {
    return this.supplier.save(actor, dto, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T10 4–5 — Submeter (nº DEV; aprovação acima do limite da UN)' })
  submit(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supplier.submit(actor, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T10 5 — Aprovar (Admin da UN / Super Admin; não o criador)' })
  approve(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveReturnDto) {
    return this.supplier.approve(actor, id, dto.comment);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T10 5 — Rejeitar (motivo obrigatório)' })
  reject(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReturnReasonDto) {
    return this.supplier.reject(actor, id, dto.reason);
  }

  @Post(':id/ship')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T10 6 — Confirmar a saída (movimentos "Devolução a Fornecedor")' })
  ship(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supplier.ship(actor, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T10 — Cancelar antes da saída (motivo obrigatório)' })
  cancel(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReturnReasonDto) {
    return this.supplier.cancel(actor, id, dto.reason);
  }

  @Post(':id/resolution')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T10 7 — Registar a resolução com o fornecedor (informativo)' })
  resolve(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveReturnDto) {
    return this.supplier.resolve(actor, id, dto);
  }

  @Post(':id/prints')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T10 6 — Registar impressão da Nota de Devolução (Original / 2.ª via)' })
  print(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supplier.recordPrint(actor, id);
  }
}
