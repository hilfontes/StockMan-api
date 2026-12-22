import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { CancelSaleDto, CreateSaleDto, FiscalDocumentDto, ListSalesQueryDto, SaleProductsQueryDto } from './application/sale.dtos';
import { SaleUseCases } from './application/sale.use-cases';
import { SALE_REPOSITORY } from './domain/sale-repository.interface';
import { SalePrismaRepository } from './infrastructure/sale.prisma-repository';

@ApiTags('sales')
@ApiBearerAuth()
@Controller({ path: 'sales', version: '1' })
export class SalesController {
  constructor(private readonly uc: SaleUseCases) {}

  @Get()
  @ApiOperation({ summary: 'UC-S16 — Listar vendas (indicadores e filtros)' })
  list(@CurrentUser() actor: AuthContext, @Query() q: ListSalesQueryDto) {
    return this.uc.list(actor, q);
  }

  @Get('points')
  @ApiOperation({ summary: 'UC-S16 — Pontos de stock onde o utilizador pode vender' })
  points(@CurrentUser() actor: AuthContext) {
    return this.uc.points(actor);
  }

  @Get('products')
  @ApiOperation({ summary: 'UC-S16 — Produtos com preço e disponível no ponto' })
  products(@CurrentUser() actor: AuthContext, @Query() q: SaleProductsQueryDto) {
    return this.uc.products(actor, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'UC-S16 — Detalhe da venda' })
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.get(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-S16 — Registar venda (número VD; saída imediata de stock)' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateSaleDto) {
    return this.uc.create(actor, dto);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S16 — Anular venda (devolve o stock; motivo obrigatório)' })
  async cancel(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelSaleDto) {
    await this.uc.cancel(actor, id, dto.reason);
    return { status: 'CANCELLED' };
  }

  @Put(':id/fiscal-document')
  @ApiOperation({ summary: 'UC-S16 — Número da fatura emitida no programa certificado' })
  async fiscal(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FiscalDocumentDto) {
    await this.uc.setFiscalDocument(actor, id, dto.fiscalDocumentNumber);
    return { ok: true };
  }
}

/** UC-S16 — Vendas. */
@Module({
  controllers: [SalesController],
  providers: [SaleUseCases, { provide: SALE_REPOSITORY, useClass: SalePrismaRepository }],
})
export class SalesModule {}
