import { Module } from '@nestjs/common';
import {
  ChangeStockPointStatusUseCase,
  CreateStockPointUseCase,
  GetStockPointUseCase,
  ListStockPointsUseCase,
  UpdateStockPointUseCase,
} from './application/use-cases/stock-point.use-cases';
import { STOCK_POINT_REPOSITORY } from './domain/stock-point-repository.interface';
import { StockPointPrismaRepository } from './infrastructure/stock-point.prisma-repository';
import { StockPointsController } from './presentation/stock-points.controller';

@Module({
  controllers: [StockPointsController],
  providers: [
    CreateStockPointUseCase,
    UpdateStockPointUseCase,
    ChangeStockPointStatusUseCase,
    ListStockPointsUseCase,
    GetStockPointUseCase,
    { provide: STOCK_POINT_REPOSITORY, useClass: StockPointPrismaRepository },
  ],
})
export class StockPointsModule {}
