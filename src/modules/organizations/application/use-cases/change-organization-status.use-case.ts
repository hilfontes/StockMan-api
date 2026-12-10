import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { ConfirmationMismatchError } from '../../domain/organization.errors';
import {
  IOrganizationRepository,
  ORGANIZATION_REPOSITORY,
} from '../../domain/organization-repository.interface';
import { ChangeOrganizationStatusDto, OrganizationResponseDto } from '../dtos/organization.dtos';
import { OrganizationMapper } from '../organization.mapper';

/** UC-S15 A2/A3 — Desativar (confirmação dupla + motivo) ou reativar uma Organização. */
@Injectable()
export class ChangeOrganizationStatusUseCase {
  constructor(
    @Inject(ORGANIZATION_REPOSITORY) private readonly organizations: IOrganizationRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, dto: ChangeOrganizationStatusDto): Promise<OrganizationResponseDto> {
    AccessPolicy.assertPlatformAdmin(actor);
    const org = await this.organizations.findById(id);
    if (!org) throw new EntityNotFoundError('Organization', id);
    if (dto.status === 'INACTIVE' && dto.confirmationName?.trim() !== org.name) {
      throw new ConfirmationMismatchError();
    }
    org.changeStatus(dto.status);
    await this.organizations.save(org);
    const entry = {
      userId: actor.userId,
      action: dto.status === 'INACTIVE' ? 'ORGANIZATION_DEACTIVATED' : 'ORGANIZATION_REACTIVATED',
      entityType: 'Organization',
      entityId: id,
      after: { status: dto.status, reason: dto.reason },
    };
    await this.audit.record({ ...entry, organizationId: null });
    await this.audit.record({ ...entry, organizationId: id });
    return OrganizationMapper.toResponse(org);
  }
}
