import { Module } from '@nestjs/common';
import {
  ChangeBusinessUnitStatusUseCase,
  CreateBusinessUnitUseCase,
  GetBusinessUnitUseCase,
  ListBusinessUnitsUseCase,
  UpdateBusinessUnitUseCase,
} from './application/use-cases/business-unit.use-cases';
import { BUSINESS_UNIT_REPOSITORY } from './domain/business-unit-repository.interface';
import { BusinessUnitPrismaRepository } from './infrastructure/business-unit.prisma-repository';
import { BusinessUnitsController } from './presentation/business-units.controller';

@Module({
  controllers: [BusinessUnitsController],
  providers: [
    CreateBusinessUnitUseCase,
    UpdateBusinessUnitUseCase,
    ChangeBusinessUnitStatusUseCase,
    ListBusinessUnitsUseCase,
    GetBusinessUnitUseCase,
    { provide: BUSINESS_UNIT_REPOSITORY, useClass: BusinessUnitPrismaRepository },
  ],
})
export class BusinessUnitsModule {}
