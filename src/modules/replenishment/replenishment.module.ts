import { Controller, Get, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { ListAlertsQueryDto } from './application/replenishment.dtos';
import { ListReplenishmentAlertsUseCase } from './application/replenishment.use-cases';
import { REPLENISHMENT_REPOSITORY } from './domain/replenishment-repository.interface';
import { ReplenishmentPrismaRepository } from './infrastructure/replenishment.prisma-repository';

@ApiTags('replenishment')
@ApiBearerAuth()
@Controller({ path: 'replenishment', version: '1' })
export class ReplenishmentController {
  constructor(private readonly listUc: ListReplenishmentAlertsUseCase) {}

  @Get('alerts')
  @ApiOperation({ summary: 'UC-S11 — Alertas de reposição (stock baixo/sem stock) com quantidade e origem sugeridas' })
  alerts(@CurrentUser() actor: AuthContext, @Query() query: ListAlertsQueryDto) {
    return this.listUc.execute(actor, query);
  }
}

/** UC-S11 — Reposição (alertas e sugestões). */
@Module({
  controllers: [ReplenishmentController],
  providers: [ListReplenishmentAlertsUseCase, { provide: REPLENISHMENT_REPOSITORY, useClass: ReplenishmentPrismaRepository }],
})
export class ReplenishmentModule {}
