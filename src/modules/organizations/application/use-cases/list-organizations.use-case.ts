import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate, PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import {
  IOrganizationRepository,
  ORGANIZATION_REPOSITORY,
  OrganizationListRow,
} from '../../domain/organization-repository.interface';

/** UC-S15 — Lista de Organizações (sem dados operacionais). */
@Injectable()
export class ListOrganizationsUseCase {
  constructor(@Inject(ORGANIZATION_REPOSITORY) private readonly organizations: IOrganizationRepository) {}

  async execute(actor: AuthContext, query: PaginationQueryDto): Promise<Paginated<OrganizationListRow>> {
    AccessPolicy.assertPlatformAdmin(actor);
    const { items, total } = await this.organizations.list(query);
    return paginate(items, total, query);
  }
}
