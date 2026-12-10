import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { LastSuperAdminError } from '../../domain/user.errors';
import { IUserRepository, USER_REPOSITORY } from '../../domain/user-repository.interface';
import { UserResponseDto } from '../dtos/user.dtos';
import { UserMapper } from '../user.mapper';
import { UserScopeValidator } from '../user-scope.validator';

/** UC-S03 A3 — Desativar / reativar utilizador. */
@Injectable()
export class ChangeUserStatusUseCase {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly scope: UserScopeValidator,
  ) {}

  async execute(actor: AuthContext, id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<UserResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const user = await this.users.findById(id);
    if (!user || user.organizationId !== organizationId) throw new EntityNotFoundError('User', id);
    this.scope.assertCanManageExisting(actor, user);

    if (status === 'INACTIVE') {
      if (user.role === 'SUPER_ADMIN' && user.isActive) {
        if ((await this.users.countActiveSuperAdmins(organizationId)) <= 1) throw new LastSuperAdminError();
      }
      user.deactivate(actor.userId);
    } else {
      user.reactivate();
    }
    await this.users.save(user);
    // UC-A03 — o utilizador desativado perde as sessões abertas de imediato.
    const sessionsEnded = status === 'INACTIVE' ? await this.users.endActiveSessions(user.id, actor.userId) : 0;
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: status === 'INACTIVE' ? 'USER_DEACTIVATED' : 'USER_REACTIVATED',
      entityType: 'User',
      entityId: user.id,
      ...(sessionsEnded ? { details: { sessionsEnded } } : {}),
    });
    return UserMapper.toResponse(user);
  }
}
