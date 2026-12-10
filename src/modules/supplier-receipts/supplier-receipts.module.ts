import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { ReasonDto } from '../transfers/application/dtos/transfer.dtos';
import { ConfirmReceiptDto, ListReceiptsQueryDto, SaveReceiptDto } from './application/receipt.dtos';
import { SupplierReceiptUseCases } from './application/receipt.use-cases';
import { RECEIPT_REPOSITORY } from './domain/receipt-repository.interface';
import { SupplierReceiptPrismaRepository } from './infrastructure/receipt.prisma-repository';

@ApiTags('supplier-receipts')
@ApiBearerAuth()
@Controller({ path: 'supplier-receipts', version: '1' })
export class SupplierReceiptsController {
  constructor(private readonly uc: SupplierReceiptUseCases) {}

  @Get()
  @ApiOperation({ summary: 'UC-T08 — Listar receções de fornecedor' })
  list(@CurrentUser() actor: AuthContext, @Query() q: ListReceiptsQueryDto) {
    return this.uc.list(actor, q);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.get(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-T08 — Nova receção (em conferência ou prevista)' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: SaveReceiptDto) {
    return this.uc.save(actor, dto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'UC-T08 — Atualizar receção (antes da confirmação)' })
  update(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveReceiptDto) {
    return this.uc.save(actor, dto, id);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T08 5–6 — Confirmar receção (movimentos, custo, saldo)' })
  confirm(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ConfirmReceiptDto) {
    return this.uc.confirm(actor, id, dto.keepRemainderOpen ?? false);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T08 A2 — Aprovar receção com variação de custo' })
  approve(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.approve(actor, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T08 — Cancelar (antes da confirmação)' })
  async cancel(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    await this.uc.cancel(actor, id, dto.reason);
    return { status: 'CANCELLED' };
  }

  @Post(':id/void')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-T08 A5 — Anular receção confirmada (estorno; Admin UN)' })
  async void(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    await this.uc.void(actor, id, dto.reason);
    return { status: 'VOIDED' };
  }
}

@Module({
  controllers: [SupplierReceiptsController],
  providers: [SupplierReceiptUseCases, { provide: RECEIPT_REPOSITORY, useClass: SupplierReceiptPrismaRepository }],
})
export class SupplierReceiptsModule {}
