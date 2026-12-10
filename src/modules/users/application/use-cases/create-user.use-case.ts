import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { APP_URLS, AppUrls } from '@/shared/application/ports/org-structure.port';
import { ITokenGenerator, TOKEN_GENERATOR } from '@/shared/application/ports/security.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { normalizeEmail, User } from '../../domain/user.entity';
import { EmailAlreadyInUseError } from '../../domain/user.errors';
import { IUserRepository, USER_REPOSITORY } from '../../domain/user-repository.interface';
import { CreateUserDto, UserResponseDto } from '../dtos/user.dtos';
import { UserMapper } from '../user.mapper';
import { UserScopeValidator } from '../user-scope.validator';
import { InvitationMailer } from '../../infrastructure/invitation-mailer';

/** UC-S03 — Criar utilizador (fica "Pendente de ativação" e recebe link de ativação). */
@Injectable()
export class CreateUserUseCase {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    @Inject(TOKEN_GENERATOR) private readonly tokens: ITokenGenerator,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(APP_URLS) private readonly urls: AppUrls,
    private readonly scope: UserScopeValidator,
    private readonly invitations: InvitationMailer,
  ) {}

  async execute(actor: AuthContext, dto: CreateUserDto): Promise<UserResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const allStockPoints = dto.allStockPoints ?? true;
    await this.scope.validate(actor, {
      role: dto.role,
      businessUnitId: dto.businessUnitId ?? null,
      allStockPoints,
      stockPointIds: dto.stockPointIds ?? [],
    });

    const email = normalizeEmail(dto.email);
    if (await this.users.emailExists(email)) throw new EmailAlreadyInUseError(email);

    const user = User.create(
      {
        organizationId,
        businessUnitId: dto.role === 'SUPER_ADMIN' ? null : (dto.businessUnitId ?? null),
        name: dto.name,
        email,
        phone: dto.phone,
        role: dto.role,
        allStockPoints,
        stockPointIds: dto.stockPointIds,
        permissions: dto.permissions,
        locale: dto.locale,
        theme: dto.theme,
        extendedSessionTimeout: dto.extendedSessionTimeout,
      },
      randomUUID(),
    );
    const { token, hash } = this.tokens.generate();
    user.issueActivationToken(hash);
    await this.users.save(user);

    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'USER_CREATED',
      entityType: 'User',
      entityId: user.id,
      after: user.snapshot(),
    });
    const activationUrl = UserMapper.activationUrl(this.urls.frontendUrl, token);
    await this.invitations.send(user, activationUrl, 'NEW_USER', { invitedBy: actor.name });
    return UserMapper.toResponse(user, activationUrl);
  }
}
