import { Inject, Injectable } from '@nestjs/common';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import {
  IOrganizationRepository,
  ORGANIZATION_REPOSITORY,
} from '../../domain/organization-repository.interface';
import { OrganizationResponseDto } from '../dtos/organization.dtos';
import { OrganizationMapper } from '../organization.mapper';

/** Administrador da Plataforma: qualquer Organização. Restantes: apenas a sua. */
@Injectable()
export class GetOrganizationUseCase {
  constructor(@Inject(ORGANIZATION_REPOSITORY) private readonly organizations: IOrganizationRepository) {}

  async execute(actor: AuthContext, id?: string): Promise<OrganizationResponseDto> {
    const targetId = AccessPolicy.isPlatformAdmin(actor) && id ? id : AccessPolicy.organizationOf(actor);
    if (id && !AccessPolicy.isPlatformAdmin(actor) && id !== targetId) throw new EntityNotFoundError('Organization', id);
    const org = await this.organizations.findById(targetId);
    if (!org) throw new EntityNotFoundError('Organization', targetId);
    return OrganizationMapper.toResponse(org);
  }
}
