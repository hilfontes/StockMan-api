import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { ChangeOrganizationStatusUseCase } from './application/use-cases/change-organization-status.use-case';
import { CreateOrganizationUseCase } from './application/use-cases/create-organization.use-case';
import { GetOrganizationUseCase } from './application/use-cases/get-organization.use-case';
import { ListOrganizationsUseCase } from './application/use-cases/list-organizations.use-case';
import { ListSuperAdminsUseCase } from './application/use-cases/list-super-admins.use-case';
import { RecoverSuperAdminUseCase } from './application/use-cases/recover-super-admin.use-case';
import { UpdateOrganizationUseCase } from './application/use-cases/update-organization.use-case';
import { ORGANIZATION_REPOSITORY } from './domain/organization-repository.interface';
import { OrganizationPrismaRepository } from './infrastructure/organization.prisma-repository';
import {
  MyOrganizationController,
  PlatformOrganizationsController,
} from './presentation/organizations.controller';
import { PlatformSuperAdminsController } from './presentation/super-admins.controller';

@Module({
  imports: [UsersModule],
  controllers: [PlatformOrganizationsController, MyOrganizationController, PlatformSuperAdminsController],
  providers: [
    CreateOrganizationUseCase,
    ListOrganizationsUseCase,
    GetOrganizationUseCase,
    UpdateOrganizationUseCase,
    ChangeOrganizationStatusUseCase,
    RecoverSuperAdminUseCase,
    ListSuperAdminsUseCase,
    { provide: ORGANIZATION_REPOSITORY, useClass: OrganizationPrismaRepository },
  ],
})
export class OrganizationsModule {}
