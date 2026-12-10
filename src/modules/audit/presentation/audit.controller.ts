import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { AuditStatsQueryDto, ExportAuditQueryDto, ListAuditQueryDto } from '../application/audit.dtos';
import { AuditUseCases } from '../application/audit.use-cases';

/**
 * UC-A05 / regra 7.5 — Trilha de auditoria (consulta, exportação e integridade).
 * As regras de visibilidade (Organização, UN, Plataforma) estão em domain/audit-scope.ts.
 */
@ApiTags('audit')
@ApiBearerAuth()
@Controller({ path: 'audit', version: '1' })
@Roles('SUPER_ADMIN', 'BU_ADMIN', 'VIEWER', 'PLATFORM_ADMIN')
export class AuditController {
  constructor(private readonly uc: AuditUseCases) {}

  @Get('catalog')
  @ApiOperation({ summary: 'Ações, categorias, criticidades e entidades (filtros e legendas)' })
  catalog(@CurrentUser() actor: AuthContext) {
    return this.uc.catalog(actor);
  }

  @Get('stats')
  @ApiOperation({ summary: 'Indicadores: últimos acessos, falhas nas últimas 24 h, eventos críticos, estado da cadeia' })
  stats(@CurrentUser() actor: AuthContext, @Query() q: AuditStatsQueryDto) {
    return this.uc.stats(actor, q);
  }

  @Get('export')
  @ApiOperation({ summary: 'Exportar a pesquisa em CSV ou PDF (registado como AUDIT_EXPORTED)' })
  async export(@CurrentUser() actor: AuthContext, @Query() q: ExportAuditQueryDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const file = await this.uc.export(actor, q);
    res.setHeader('X-Export-Rows', String(file.rows));
    res.setHeader('X-Export-Truncated', String(file.truncated));
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(file.data, { type: file.contentType, length: file.data.length, disposition: `attachment; filename="${file.fileName}"` });
  }

  @Post('verify')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Selar o pendente e verificar a cadeia de hashes (AUDIT_CHAIN_VERIFIED / AUDIT_CHAIN_BROKEN)' })
  verify(@CurrentUser() actor: AuthContext) {
    return this.uc.verify(actor);
  }

  @Get()
  @ApiOperation({ summary: 'Pesquisa avançada (período, utilizador, ação, categoria, resultado, criticidade, entidade, IP, texto livre)' })
  list(@CurrentUser() actor: AuthContext, @Query() q: ListAuditQueryDto) {
    return this.uc.list(actor, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detalhe do evento (antes/depois, dados técnicos e elo da cadeia)' })
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.get(actor, id);
  }
}
