import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { ListMovementsQueryDto, ListStockQueryDto, SetStockParametersDto, StockContextQueryDto } from '../application/dtos/stock.dtos';
import {
  DashboardResult,
  GetDashboardUseCase,
  GetProductStockUseCase,
  ListMovementsUseCase,
  ListStockUseCase,
  MovementListResult,
  ProductStockDetail,
  SetStockParametersUseCase,
  StockListResult,
} from '../application/use-cases/stock.use-cases';

@ApiTags('stock')
@ApiBearerAuth()
@Controller({ path: 'stock', version: '1' })
export class StockController {
  constructor(
    private readonly listUc: ListStockUseCase,
    private readonly dashboardUc: GetDashboardUseCase,
    private readonly productUc: GetProductStockUseCase,
    private readonly parametersUc: SetStockParametersUseCase,
    private readonly movementsUc: ListMovementsUseCase,
  ) {}

  @Get('movements')
  @ApiOperation({ summary: 'UC-S10 — Movimentos de stock (Kardex)' })
  movements(@CurrentUser() actor: AuthContext, @Query() query: ListMovementsQueryDto): Promise<MovementListResult> {
    return this.movementsUc.execute(actor, query);
  }

  @Get()
  @ApiOperation({ summary: 'UC-S06 — Consultar stock no contexto ativo' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListStockQueryDto): Promise<StockListResult> {
    return this.listUc.execute(actor, query);
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'UC-S07 — Dashboard (KPIs, "A ficar sem stock", widgets)' })
  dashboard(@CurrentUser() actor: AuthContext, @Query() query: ListStockQueryDto): Promise<DashboardResult> {
    return this.dashboardUc.execute(actor, query);
  }

  @Get('products/:productId')
  @ApiOperation({ summary: 'UC-S06 A1 — Stock do produto por ponto, lotes e movimentos' })
  product(
    @CurrentUser() actor: AuthContext,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Query() context: StockContextQueryDto,
  ): Promise<ProductStockDetail> {
    return this.productUc.execute(actor, productId, context);
  }

  @Put('parameters')
  @ApiOperation({ summary: 'UC-S02 A2 — Definir mínimo/máximo por produto e ponto' })
  parameters(@CurrentUser() actor: AuthContext, @Body() dto: SetStockParametersDto): Promise<{ updated: number }> {
    return this.parametersUc.execute(actor, dto);
  }
}
