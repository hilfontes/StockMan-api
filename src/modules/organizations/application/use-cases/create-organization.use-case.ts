import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { APP_URLS, AppUrls } from '@/shared/application/ports/org-structure.port';
import { ITokenGenerator, TOKEN_GENERATOR } from '@/shared/application/ports/security.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { normalizeEmail, User } from '@/modules/users/domain/user.entity';
import { EmailAlreadyInUseError } from '@/modules/users/domain/user.errors';
import { IUserRepository, USER_REPOSITORY } from '@/modules/users/domain/user-repository.interface';
import { UserMapper } from '@/modules/users/application/user.mapper';
import { InvitationMailer } from '@/modules/users/infrastructure/invitation-mailer';
import { Organization } from '../../domain/organization.entity';
import {
  IOrganizationRepository,
  ORGANIZATION_REPOSITORY,
} from '../../domain/organization-repository.interface';
import { CreateOrganizationDto, CreateOrganizationResponseDto } from '../dtos/organization.dtos';
import { OrganizationMapper } from '../organization.mapper';

/** UC-S15 — Criar Organização com o primeiro Super Admin de UN (Administrador da Plataforma). */
@Injectable()
export class CreateOrganizationUseCase {
  constructor(
    @Inject(ORGANIZATION_REPOSITORY) private readonly organizations: IOrganizationRepository,
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    @Inject(TOKEN_GENERATOR) private readonly tokens: ITokenGenerator,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(APP_URLS) private readonly urls: AppUrls,
    private readonly invitations: InvitationMailer,
  ) {}

  async execute(actor: AuthContext, dto: CreateOrganizationDto): Promise<CreateOrganizationResponseDto> {
    AccessPolicy.assertPlatformAdmin(actor);

    const founderEmail = normalizeEmail(dto.founder.email);
    if (await this.users.emailExists(founderEmail)) throw new EmailAlreadyInUseError(founderEmail);

    const organization = Organization.create(dto, randomUUID());
    const founder = User.create(
      {
        organizationId: organization.id,
        businessUnitId: null,
        name: dto.founder.name,
        email: founderEmail,
        phone: dto.founder.phone,
        role: 'SUPER_ADMIN',
        locale: organization.snapshot().locale,
      },
      randomUUID(),
    );
    const { token, hash } = this.tokens.generate();
    founder.issueActivationToken(hash);

    await this.organizations.createWithFounder(organization, founder, dto.seedDefaults ?? true);
    await this.audit.record({
      organizationId: null, // auditoria da plataforma
      userId: actor.userId,
      action: 'ORGANIZATION_CREATED',
      entityType: 'Organization',
      entityId: organization.id,
      after: { ...organization.snapshot(), founder: { id: founder.id, email: founder.email } },
    });
    await this.audit.record({
      organizationId: organization.id,
      userId: actor.userId,
      action: 'SUPER_ADMIN_CREATED',
      entityType: 'User',
      entityId: founder.id,
      after: founder.snapshot(),
    });

    const founderActivationUrl = UserMapper.activationUrl(this.urls.frontendUrl, token);
    await this.invitations.send(founder, founderActivationUrl, 'FOUNDER', { organizationName: organization.name });
    return {
      organization: OrganizationMapper.toResponse(organization),
      founderId: founder.id,
      founderActivationUrl,
    };
  }
}
