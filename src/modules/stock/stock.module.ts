import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import {
  GetDashboardUseCase,
  GetProductStockUseCase,
  ListMovementsUseCase,
  ListStockUseCase,
  SetStockParametersUseCase,
  StockListingService,
} from './application/use-cases/stock.use-cases';
import { STOCK_QUERY_REPOSITORY } from './domain/stock-query.repository.interface';
import { StockQueryPrismaRepository } from './infrastructure/stock-query.prisma-repository';
import { StockController } from './presentation/stock.controller';

/** Consulta de stock e dashboard (UC-S06, UC-S07) e parâmetros mínimo/máximo. */
@Module({
  imports: [CatalogModule],
  controllers: [StockController],
  providers: [
    StockListingService,
    ListStockUseCase,
    GetDashboardUseCase,
    GetProductStockUseCase,
    SetStockParametersUseCase,
    ListMovementsUseCase,
    { provide: STOCK_QUERY_REPOSITORY, useClass: StockQueryPrismaRepository },
  ],
})
export class StockModule {}
