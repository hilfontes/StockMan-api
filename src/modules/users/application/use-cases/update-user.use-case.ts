import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { LastSuperAdminError } from '../../domain/user.errors';
import { IUserRepository, USER_REPOSITORY } from '../../domain/user-repository.interface';
import { UpdateUserDto, UserResponseDto } from '../dtos/user.dtos';
import { UserMapper } from '../user.mapper';
import { UserScopeValidator } from '../user-scope.validator';

/** UC-S03 A1/A2 — Editar utilizador (inclui transferência entre UN da mesma Organização). */
@Injectable()
export class UpdateUserUseCase {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly scope: UserScopeValidator,
  ) {}

  async execute(actor: AuthContext, id: string, dto: UpdateUserDto): Promise<UserResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const user = await this.users.findById(id);
    if (!user || user.organizationId !== organizationId) throw new EntityNotFoundError('User', id);
    this.scope.assertCanManageExisting(actor, user);

    const changingBu = dto.businessUnitId !== undefined && dto.businessUnitId !== user.businessUnitId;
    if (changingBu) AccessPolicy.assertSuperAdmin(actor); // UC-S03 A2

    const role = dto.role ?? user.role;
    const target = {
      role,
      businessUnitId: role === 'SUPER_ADMIN' ? null : (dto.businessUnitId ?? user.businessUnitId),
      allStockPoints: dto.allStockPoints ?? user.allStockPoints,
      stockPointIds: dto.stockPointIds ?? (changingBu ? [] : user.stockPointIds),
    };
    await this.scope.validate(actor, target);

    if (user.role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN' && user.isActive) {
      if (actor.userId === user.id) throw new LastSuperAdminError();
      if ((await this.users.countActiveSuperAdmins(organizationId)) <= 1) throw new LastSuperAdminError();
    }

    const before = user.snapshot();
    user.update({
      name: dto.name,
      phone: dto.phone,
      permissions: dto.permissions,
      extendedSessionTimeout: dto.extendedSessionTimeout,
      ...target,
    });
    await this.users.save(user);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'USER_UPDATED',
      entityType: 'User',
      entityId: user.id,
      before,
      after: user.snapshot(),
    });
    return UserMapper.toResponse(user);
  }
}
