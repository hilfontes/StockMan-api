import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { ListSuperAdminsQueryDto, ListSuperAdminsUseCase } from '../application/use-cases/list-super-admins.use-case';

/** Plataforma › Super Admins de UN (UC-S15) — só leitura; a criação faz-se em Organizações. */
@ApiTags('platform')
@ApiBearerAuth()
@Controller({ path: 'platform/super-admins', version: '1' })
@Roles('PLATFORM_ADMIN')
export class PlatformSuperAdminsController {
  constructor(private readonly listSuperAdmins: ListSuperAdminsUseCase) {}

  @Get()
  @ApiOperation({ summary: 'UC-S15 — Super Admins de UN de todas as Organizações (estado, último acesso, 2FA, bloqueio)' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListSuperAdminsQueryDto) {
    return this.listSuperAdmins.execute(actor, query);
  }
}
