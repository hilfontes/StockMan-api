import { Module } from '@nestjs/common';
import { RequisitionAccessService } from './application/requisition-access.service';
import { RequisitionNotices } from './application/requisition-notices';
import { RequisitionWorkflowUseCases, SaveRequisitionUseCase } from './application/requisition-command.use-cases';
import {
  GetRequisitionUseCase,
  ListRequisitionsUseCase,
  RequisitionCountsUseCase,
  RequisitionPointsUseCase,
  RequisitionProductsUseCase,
} from './application/requisition-query.use-cases';
import { REQUISITION_REPOSITORY } from './domain/requisition-repository.interface';
import { RequisitionPrismaRepository } from './infrastructure/requisition.prisma-repository';
import { RequisitionsController } from './presentation/requisitions.controller';

/** UC-T09 — Requisições Internas. */
@Module({
  controllers: [RequisitionsController],
  providers: [
    RequisitionAccessService,
    RequisitionNotices,
    ListRequisitionsUseCase,
    RequisitionCountsUseCase,
    GetRequisitionUseCase,
    RequisitionPointsUseCase,
    RequisitionProductsUseCase,
    SaveRequisitionUseCase,
    RequisitionWorkflowUseCases,
    { provide: REQUISITION_REPOSITORY, useClass: RequisitionPrismaRepository },
  ],
})
export class RequisitionsModule {}
