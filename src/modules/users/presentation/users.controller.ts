import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Paginated } from '@/shared/application/dtos/pagination.dto';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { UserListRow } from '../domain/user-repository.interface';
import {
  ChangeUserStatusDto,
  CreateUserDto,
  ListUsersQueryDto,
  UpdatePreferencesDto,
  UpdateUserDto,
  UserResponseDto,
} from '../application/dtos/user.dtos';
import { ChangeUserStatusUseCase } from '../application/use-cases/change-user-status.use-case';
import { CreateUserUseCase } from '../application/use-cases/create-user.use-case';
import { GetUserUseCase } from '../application/use-cases/get-user.use-case';
import { ListUsersUseCase } from '../application/use-cases/list-users.use-case';
import { ResendInvitationUseCase } from '../application/use-cases/resend-invitation.use-case';
import { UpdateMyPreferencesUseCase } from '../application/use-cases/update-my-preferences.use-case';
import { UpdateUserUseCase } from '../application/use-cases/update-user.use-case';

@ApiTags('users')
@ApiBearerAuth()
@Controller({ path: 'users', version: '1' })
export class UsersController {
  constructor(
    private readonly createUser: CreateUserUseCase,
    private readonly updateUser: UpdateUserUseCase,
    private readonly changeStatus: ChangeUserStatusUseCase,
    private readonly resendInvitation: ResendInvitationUseCase,
    private readonly listUsers: ListUsersUseCase,
    private readonly getUser: GetUserUseCase,
    private readonly updatePreferences: UpdateMyPreferencesUseCase,
  ) {}

  @Get()
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @ApiOperation({ summary: 'UC-S03 — Listar utilizadores' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListUsersQueryDto): Promise<Paginated<UserListRow>> {
    return this.listUsers.execute(actor, query);
  }

  @Post()
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'UC-S03 — Criar utilizador' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateUserDto): Promise<UserResponseDto> {
    return this.createUser.execute(actor, dto);
  }

  @Patch('me/preferences')
  @Roles('PLATFORM_ADMIN', 'SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER', 'WAREHOUSE_OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'UC-S13 — Guardar tema/idioma do utilizador autenticado' })
  preferences(@CurrentUser() actor: AuthContext, @Body() dto: UpdatePreferencesDto): Promise<UserResponseDto> {
    return this.updatePreferences.execute(actor, dto);
  }

  @Get(':id')
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<UserResponseDto> {
    return this.getUser.execute(actor, id);
  }

  @Patch(':id')
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @ApiOperation({ summary: 'UC-S03 A1/A2 — Editar utilizador' })
  update(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
  ): Promise<UserResponseDto> {
    return this.updateUser.execute(actor, id, dto);
  }

  @Patch(':id/status')
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @ApiOperation({ summary: 'UC-S03 A3 — Desativar / reativar' })
  status(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeUserStatusDto,
  ): Promise<UserResponseDto> {
    return this.changeStatus.execute(actor, id, dto.status);
  }

  @Post(':id/invitation')
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @ApiOperation({ summary: 'UC-S03 A4 — Reenviar convite' })
  invite(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<UserResponseDto> {
    return this.resendInvitation.execute(actor, id);
  }
}
