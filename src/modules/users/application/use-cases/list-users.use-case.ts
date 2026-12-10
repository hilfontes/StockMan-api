import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError } from '@/shared/domain/errors/domain.error';
import {
  IUserRepository,
  USER_REPOSITORY,
  UserListRow,
} from '../../domain/user-repository.interface';
import { ListUsersQueryDto } from '../dtos/user.dtos';

/** UC-S03 — Lista: Super Admin vê a Organização; Admin da UN vê apenas a sua UN. */
@Injectable()
export class ListUsersUseCase {
  constructor(@Inject(USER_REPOSITORY) private readonly users: IUserRepository) {}

  async execute(actor: AuthContext, query: ListUsersQueryDto): Promise<Paginated<UserListRow>> {
    const organizationId = AccessPolicy.organizationOf(actor);
    let businessUnitId = query.businessUnitId;
    if (actor.role === 'BU_ADMIN') {
      if (businessUnitId && businessUnitId !== actor.businessUnitId) throw new AccessDeniedError();
      businessUnitId = actor.businessUnitId ?? undefined;
    } else if (actor.role !== 'SUPER_ADMIN') {
      throw new AccessDeniedError();
    }
    const { items, total } = await this.users.list({
      organizationId,
      businessUnitId,
      role: query.role,
      status: query.userStatus,
      search: query.search,
      page: query.page,
      pageSize: query.pageSize,
    });
    return paginate(items, total, query);
  }
}
