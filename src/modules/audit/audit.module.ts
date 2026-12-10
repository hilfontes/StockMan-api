import { Module } from '@nestjs/common';
import { AuditUseCases } from './application/audit.use-cases';
import { AUDIT_QUERY_REPOSITORY } from './domain/audit-repository.interface';
import { AuditChainService } from './infrastructure/audit-chain.service';
import { AuditQueryPrismaRepository } from './infrastructure/audit-query.prisma-repository';
import { AuditController } from './presentation/audit.controller';

/**
 * UC-A05 — Trilha de auditoria: consulta, exportação, selagem periódica (cadeia de hashes)
 * e verificação da integridade. O registo de eventos (AUDIT_LOG) está no SharedModule.
 */
@Module({
  controllers: [AuditController],
  providers: [AuditUseCases, AuditChainService, { provide: AUDIT_QUERY_REPOSITORY, useClass: AuditQueryPrismaRepository }],
  exports: [AuditChainService],
})
export class AuditModule {}
