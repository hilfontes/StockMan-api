import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { APP_URLS, AppUrls } from '@/shared/application/ports/org-structure.port';
import { ITokenGenerator, TOKEN_GENERATOR } from '@/shared/application/ports/security.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { IUserRepository, USER_REPOSITORY } from '../../domain/user-repository.interface';
import { UserResponseDto } from '../dtos/user.dtos';
import { UserMapper } from '../user.mapper';
import { UserScopeValidator } from '../user-scope.validator';
import { InvitationMailer } from '../../infrastructure/invitation-mailer';

/** UC-S03 A4 — Reenviar convite / forçar redefinição de password. */
@Injectable()
export class ResendInvitationUseCase {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    @Inject(TOKEN_GENERATOR) private readonly tokens: ITokenGenerator,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(APP_URLS) private readonly urls: AppUrls,
    private readonly scope: UserScopeValidator,
    private readonly invitations: InvitationMailer,
  ) {}

  async execute(actor: AuthContext, id: string): Promise<UserResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const user = await this.users.findById(id);
    if (!user || user.organizationId !== organizationId) throw new EntityNotFoundError('User', id);
    this.scope.assertCanManageExisting(actor, user);

    const { token, hash } = this.tokens.generate();
    user.issueActivationToken(hash);
    await this.users.save(user);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'USER_INVITATION_RESENT',
      entityType: 'User',
      entityId: user.id,
    });
    const activationUrl = UserMapper.activationUrl(this.urls.frontendUrl, token);
    await this.invitations.send(user, activationUrl, 'RESEND', { invitedBy: actor.name });
    return UserMapper.toResponse(user, activationUrl);
  }
}
