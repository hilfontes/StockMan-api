import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { ReportSchedulesService } from '../application/report-schedules.service';
import { ExportReportQueryDto, ListViewsQueryDto, ReportFiltersDto, SaveScheduleDto, SaveViewDto, ScheduleStatusDto } from '../application/reports.dtos';
import { ReportsService } from '../application/reports.service';

const ORG_ROLES = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER', 'WAREHOUSE_OPERATOR', 'VIEWER'] as const;

@ApiTags('reports')
@ApiBearerAuth()
@Roles(...ORG_ROLES)
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly schedules: ReportSchedulesService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'UC-S12 2 — Catálogo de relatórios visíveis ao perfil (com favoritos)' })
  catalog(@CurrentUser() actor: AuthContext) {
    return this.reports.catalog(actor);
  }

  @Get('recipients')
  @ApiOperation({ summary: 'UC-S12 A1 — Destinatários internos possíveis (utilizadores ativos da Organização)' })
  recipients(@CurrentUser() actor: AuthContext) {
    return this.schedules.recipients(actor);
  }

  // ─── Vistas (A2) ───────────────────────────────────────────────────────────

  @Get('views')
  @ApiOperation({ summary: 'UC-S12 A2 — Vistas guardadas (próprias e partilhadas da Organização)' })
  views(@CurrentUser() actor: AuthContext, @Query() q: ListViewsQueryDto) {
    return this.reports.listViews(actor, q.reportKey);
  }

  @Post('views')
  @ApiOperation({ summary: 'UC-S12 A2 — Guardar filtros como vista' })
  createView(@CurrentUser() actor: AuthContext, @Body() dto: SaveViewDto) {
    return this.reports.createView(actor, dto);
  }

  @Put('views/:id')
  @ApiOperation({ summary: 'UC-S12 A2 — Alterar vista (autor)' })
  updateView(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveViewDto) {
    return this.reports.updateView(actor, id, dto);
  }

  @Delete('views/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'UC-S12 A2 — Eliminar vista (autor ou Super Admin)' })
  async deleteView(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.reports.deleteView(actor, id);
  }

  // ─── Agendamentos (A1) ─────────────────────────────────────────────────────

  @Get('schedules')
  @ApiOperation({ summary: 'UC-S12 A1 — Agendamentos (próprios; Super Admin vê os da Organização)' })
  listSchedules(@CurrentUser() actor: AuthContext) {
    return this.schedules.list(actor);
  }

  @Post('schedules')
  @ApiOperation({ summary: 'UC-S12 A1 — Agendar envio periódico por email' })
  createSchedule(@CurrentUser() actor: AuthContext, @Body() dto: SaveScheduleDto) {
    return this.schedules.create(actor, dto);
  }

  @Put('schedules/:id')
  @ApiOperation({ summary: 'UC-S12 A1 — Alterar agendamento (dono)' })
  updateSchedule(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveScheduleDto) {
    return this.schedules.update(actor, id, dto);
  }

  @Patch('schedules/:id/status')
  @ApiOperation({ summary: 'UC-S12 A1 — Ativar / desativar agendamento' })
  scheduleStatus(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ScheduleStatusDto) {
    return this.schedules.setActive(actor, id, dto.active);
  }

  @Delete('schedules/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'UC-S12 A1 — Eliminar agendamento' })
  async deleteSchedule(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.schedules.remove(actor, id);
  }

  @Post('schedules/:id/run')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S12 A1 — Executar agora (gera e envia por email)' })
  runSchedule(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedules.runNow(actor, id);
  }

  // ─── Relatório ─────────────────────────────────────────────────────────────

  @Get(':key')
  @ApiOperation({ summary: 'UC-S12 3 — Definição do relatório (filtros aplicáveis)' })
  detail(@CurrentUser() actor: AuthContext, @Param('key') key: string) {
    return this.reports.detail(actor, key);
  }

  @Post(':key/run')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S12 4 — Gerar (tabela, totais, gráfico; até 10 000 linhas no ecrã)' })
  run(@CurrentUser() actor: AuthContext, @Param('key') key: string, @Body() filters: ReportFiltersDto) {
    return this.reports.run(actor, key, filters);
  }

  @Post(':key/export')
  @HttpCode(200)
  @ApiOperation({ summary: 'UC-S12 5 — Exportar PDF / Excel / CSV (até 50 000 linhas)' })
  async export(
    @CurrentUser() actor: AuthContext,
    @Param('key') key: string,
    @Query() q: ExportReportQueryDto,
    @Body() filters: ReportFiltersDto,
  ): Promise<StreamableFile> {
    const file = await this.reports.export(actor, key, filters, q.format);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `attachment; filename="${file.fileName}"`,
    });
  }

  @Put(':key/favorite')
  @ApiOperation({ summary: 'UC-S12 2 — Marcar como favorito' })
  favorite(@CurrentUser() actor: AuthContext, @Param('key') key: string) {
    return this.reports.setFavorite(actor, key, true);
  }

  @Delete(':key/favorite')
  @ApiOperation({ summary: 'UC-S12 2 — Remover dos favoritos' })
  unfavorite(@CurrentUser() actor: AuthContext, @Param('key') key: string) {
    return this.reports.setFavorite(actor, key, false);
  }
}
