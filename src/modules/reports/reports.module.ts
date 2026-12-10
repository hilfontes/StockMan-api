import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ReportSchedulesService } from './application/report-schedules.service';
import { ReportsService } from './application/reports.service';
import { ReportsController } from './presentation/reports.controller';

/**
 * UC-S12 — Relatórios: catálogo, execução com visibilidade, exportação PDF/Excel/CSV, vistas,
 * favoritos e agendamentos por email. O SESSION_READER (auth) carrega o contexto do dono de um
 * agendamento, tal como a JwtStrategy faz em cada pedido.
 */
@Module({
  imports: [AuthModule],
  controllers: [ReportsController],
  providers: [ReportsService, ReportSchedulesService],
  exports: [ReportsService],
})
export class ReportsModule {}
