import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { ListExpiryLotsQueryDto, SetPromotionDto } from './application/expiry.dtos';
import { ExpiryUseCases } from './application/expiry.use-cases';
import { EXPIRY_REPOSITORY } from './domain/expiry-repository.interface';
import { ExpiryPrismaRepository } from './infrastructure/expiry.prisma-repository';

@ApiTags('expiry')
@ApiBearerAuth()
@Controller({ path: 'expiry', version: '1' })
export class ExpiryController {
  constructor(private readonly uc: ExpiryUseCases) {}

  @Get('lots')
  @ApiOperation({ summary: 'UC-S11 Validades — Lotes expirados / a expirar, com indicadores' })
  list(@CurrentUser() actor: AuthContext, @Query() q: ListExpiryLotsQueryDto) {
    return this.uc.list(actor, q);
  }

  @Patch('lots/:id/promotion')
  @ApiOperation({ summary: 'UC-S11 Validades 4 — Marcar/desmarcar lote em promoção (informativo)' })
  setPromotion(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetPromotionDto) {
    return this.uc.setPromotion(actor, id, dto.onPromotion);
  }
}

/** UC-S11 — Validades (lotes a expirar e expirados). */
@Module({
  controllers: [ExpiryController],
  providers: [ExpiryUseCases, { provide: EXPIRY_REPOSITORY, useClass: ExpiryPrismaRepository }],
})
export class ExpiryModule {}
