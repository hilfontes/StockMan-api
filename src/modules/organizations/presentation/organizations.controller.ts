import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Paginated, PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { UserResponseDto } from '@/modules/users/application/dtos/user.dtos';
import { OrganizationListRow } from '../domain/organization-repository.interface';
import {
  ChangeOrganizationStatusDto,
  CreateOrganizationDto,
  CreateOrganizationResponseDto,
  OrganizationResponseDto,
  RecoverySuperAdminDto,
  UpdateOrganizationDto,
} from '../application/dtos/organization.dtos';
import { ChangeOrganizationStatusUseCase } from '../application/use-cases/change-organization-status.use-case';
import { CreateOrganizationUseCase } from '../application/use-cases/create-organization.use-case';
import { GetOrganizationUseCase } from '../application/use-cases/get-organization.use-case';
import { ListOrganizationsUseCase } from '../application/use-cases/list-organizations.use-case';
import { RecoverSuperAdminUseCase } from '../application/use-cases/recover-super-admin.use-case';
import { UpdateOrganizationUseCase } from '../application/use-cases/update-organization.use-case';

/** Área "Plataforma" — exclusiva do Administrador da Plataforma (UC-S15). */
@ApiTags('platform')
@ApiBearerAuth()
@Controller({ path: 'platform/organizations', version: '1' })
@Roles('PLATFORM_ADMIN')
export class PlatformOrganizationsController {
  constructor(
    private readonly createOrganization: CreateOrganizationUseCase,
    private readonly listOrganizations: ListOrganizationsUseCase,
    private readonly getOrganization: GetOrganizationUseCase,
    private readonly updateOrganization: UpdateOrganizationUseCase,
    private readonly changeStatus: ChangeOrganizationStatusUseCase,
    private readonly recoverSuperAdmin: RecoverSuperAdminUseCase,
  ) {}

  @Get()
  @ApiOperation({ summary: 'UC-S15 — Listar Organizações' })
  list(@CurrentUser() actor: AuthContext, @Query() query: PaginationQueryDto): Promise<Paginated<OrganizationListRow>> {
    return this.listOrganizations.execute(actor, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'UC-S15 — Criar Organização e primeiro Super Admin de UN' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateOrganizationDto): Promise<CreateOrganizationResponseDto> {
    return this.createOrganization.execute(actor, dto);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<OrganizationResponseDto> {
    return this.getOrganization.execute(actor, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'UC-S15 A1 — Editar Organização' })
  update(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrganizationDto,
  ): Promise<OrganizationResponseDto> {
    return this.updateOrganization.execute(actor, id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'UC-S15 A2/A3 — Desativar / reativar Organização' })
  status(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeOrganizationStatusDto,
  ): Promise<OrganizationResponseDto> {
    return this.changeStatus.execute(actor, id, dto);
  }

  @Post(':id/super-admins')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'UC-S15 A4 — Recuperação de acesso (novo Super Admin de UN)' })
  recover(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecoverySuperAdminDto,
  ): Promise<UserResponseDto> {
    return this.recoverSuperAdmin.execute(actor, id, dto);
  }
}

/** A Organização do utilizador autenticado (Configurações da Organização). */
@ApiTags('organization')
@ApiBearerAuth()
@Controller({ path: 'organization', version: '1' })
export class MyOrganizationController {
  constructor(
    private readonly getOrganization: GetOrganizationUseCase,
    private readonly updateOrganization: UpdateOrganizationUseCase,
  ) {}

  @Get()
  get(@CurrentUser() actor: AuthContext): Promise<OrganizationResponseDto> {
    return this.getOrganization.execute(actor);
  }

  @Patch()
  @Roles('SUPER_ADMIN')
  update(@CurrentUser() actor: AuthContext, @Body() dto: UpdateOrganizationDto): Promise<OrganizationResponseDto> {
    return this.updateOrganization.execute(actor, actor.organizationId ?? '', dto);
  }
}
