import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import {
  IOrganizationRepository,
  ORGANIZATION_REPOSITORY,
} from '../../domain/organization-repository.interface';
import { OrganizationResponseDto, UpdateOrganizationDto } from '../dtos/organization.dtos';
import { OrganizationMapper } from '../organization.mapper';

/**
 * UC-S15 A1 — Administrador da Plataforma edita qualquer campo; o Super Admin de UN edita
 * apenas contactos da sua Organização.
 */
@Injectable()
export class UpdateOrganizationUseCase {
  constructor(
    @Inject(ORGANIZATION_REPOSITORY) private readonly organizations: IOrganizationRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, dto: UpdateOrganizationDto): Promise<OrganizationResponseDto> {
    const isPlatform = AccessPolicy.isPlatformAdmin(actor);
    if (!isPlatform) {
      AccessPolicy.assertSuperAdmin(actor);
      if (actor.organizationId !== id) throw new EntityNotFoundError('Organization', id);
      if (dto.name !== undefined || dto.nif !== undefined || dto.currency !== undefined) {
        throw new AccessDeniedError('O Super Admin de UN só pode alterar contactos e idioma da Organização');
      }
    }
    const org = await this.organizations.findById(id);
    if (!org) throw new EntityNotFoundError('Organization', id);

    const before = org.snapshot();
    org.update(dto);
    await this.organizations.save(org);
    await this.audit.record({
      organizationId: isPlatform ? null : id,
      userId: actor.userId,
      action: 'ORGANIZATION_UPDATED',
      entityType: 'Organization',
      entityId: id,
      before,
      after: org.snapshot(),
    });
    // UC-A05 1.3.3 — alteração de configuração de segurança
    if (dto.requireTwoFactor !== undefined && dto.requireTwoFactor !== before.requireTwoFactor) {
      const entry = {
        userId: actor.userId,
        action: 'SECURITY_SETTINGS_CHANGED',
        entityType: 'Organization',
        entityId: id,
        severity: 'HIGH' as const,
        before: { requireTwoFactor: before.requireTwoFactor },
        after: { requireTwoFactor: dto.requireTwoFactor },
        details: { changed: ['requireTwoFactor'] },
      };
      await this.audit.record({ ...entry, organizationId: id });
      if (isPlatform) await this.audit.record({ ...entry, organizationId: null });
    }
    return OrganizationMapper.toResponse(org);
  }
}
