import { Module } from '@nestjs/common';
import { SupplierReturnUseCases } from './application/supplier-return.use-cases';
import { TransferReturnUseCases } from './application/transfer-return.use-cases';
import { RETURN_REPOSITORY } from './domain/return-repository.interface';
import { ReturnPrismaRepository } from './infrastructure/return.prisma-repository';
import { ReturnsController } from './presentation/returns.controller';

/** UC-T10 — Devoluções (a fornecedor e retorno à origem). */
@Module({
  controllers: [ReturnsController],
  providers: [SupplierReturnUseCases, TransferReturnUseCases, { provide: RETURN_REPOSITORY, useClass: ReturnPrismaRepository }],
})
export class ReturnsModule {}
