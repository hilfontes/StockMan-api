import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { APP_URLS, AppUrls } from '@/shared/application/ports/org-structure.port';
import { ITokenGenerator, TOKEN_GENERATOR } from '@/shared/application/ports/security.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { UserMapper } from '@/modules/users/application/user.mapper';
import { InvitationMailer } from '@/modules/users/infrastructure/invitation-mailer';
import { UserResponseDto } from '@/modules/users/application/dtos/user.dtos';
import { normalizeEmail, User } from '@/modules/users/domain/user.entity';
import { EmailAlreadyInUseError } from '@/modules/users/domain/user.errors';
import { IUserRepository, USER_REPOSITORY } from '@/modules/users/domain/user-repository.interface';
import {
  IOrganizationRepository,
  ORGANIZATION_REPOSITORY,
} from '../../domain/organization-repository.interface';
import { RecoverySuperAdminDto } from '../dtos/organization.dtos';

/**
 * UC-S15 A4 — Recuperação de acesso: o Administrador da Plataforma cria um novo Super Admin
 * de UN, com motivo, registado nas duas auditorias. Continua sem acesso a dados operacionais.
 */
@Injectable()
export class RecoverSuperAdminUseCase {
  constructor(
    @Inject(ORGANIZATION_REPOSITORY) private readonly organizations: IOrganizationRepository,
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    @Inject(TOKEN_GENERATOR) private readonly tokens: ITokenGenerator,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(APP_URLS) private readonly urls: AppUrls,
    private readonly invitations: InvitationMailer,
  ) {}

  async execute(actor: AuthContext, organizationId: string, dto: RecoverySuperAdminDto): Promise<UserResponseDto> {
    AccessPolicy.assertPlatformAdmin(actor);
    const org = await this.organizations.findById(organizationId);
    if (!org) throw new EntityNotFoundError('Organization', organizationId);

    const email = normalizeEmail(dto.email);
    if (await this.users.emailExists(email)) throw new EmailAlreadyInUseError(email);

    const user = User.create(
      { organizationId, businessUnitId: null, name: dto.name, email, phone: dto.phone, role: 'SUPER_ADMIN' },
      randomUUID(),
    );
    const { token, hash } = this.tokens.generate();
    user.issueActivationToken(hash);
    await this.users.save(user);

    const entry = {
      userId: actor.userId,
      action: 'SUPER_ADMIN_RECOVERY',
      entityType: 'User',
      entityId: user.id,
      after: { email, reason: dto.reason },
    };
    await this.audit.record({ ...entry, organizationId: null });
    await this.audit.record({ ...entry, organizationId });
    const activationUrl = UserMapper.activationUrl(this.urls.frontendUrl, token);
    await this.invitations.send(user, activationUrl, 'SUPER_ADMIN_RECOVERY', { organizationName: org.name });
    return UserMapper.toResponse(user, activationUrl);
  }
}
