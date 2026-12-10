import { Module } from '@nestjs/common';
import { SaveTransferUseCase, TransferSubmitter, TransferWorkflowUseCases } from './application/use-cases/transfer-command.use-cases';
import { TransferAccessService } from './application/use-cases/transfer-access.service';
import { TransferNotices } from './application/use-cases/transfer-notices';
import {
  GetTransferUseCase,
  ListTransfersUseCase,
  TransferPointsUseCase,
  TransferProductsUseCase,
} from './application/use-cases/transfer-query.use-cases';
import { TRANSFER_REPOSITORY } from './domain/transfer-repository.interface';
import { TransferPrismaRepository } from './infrastructure/transfer.prisma-repository';
import { TransfersController } from './presentation/transfers.controller';

/** Remessas entre pontos de stock da mesma Organização (UC-T01 a UC-T07). */
@Module({
  controllers: [TransfersController],
  providers: [
    TransferAccessService,
    TransferNotices,
    ListTransfersUseCase,
    GetTransferUseCase,
    TransferPointsUseCase,
    TransferProductsUseCase,
    TransferSubmitter,
    SaveTransferUseCase,
    TransferWorkflowUseCases,
    { provide: TRANSFER_REPOSITORY, useClass: TransferPrismaRepository },
  ],
})
export class TransfersModule {}
