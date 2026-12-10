import { Inject, Injectable } from '@nestjs/common';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { IUserRepository, USER_REPOSITORY } from '../../domain/user-repository.interface';
import { UserResponseDto } from '../dtos/user.dtos';
import { UserMapper } from '../user.mapper';
import { UserScopeValidator } from '../user-scope.validator';

@Injectable()
export class GetUserUseCase {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    private readonly scope: UserScopeValidator,
  ) {}

  async execute(actor: AuthContext, id: string): Promise<UserResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const user = await this.users.findById(id);
    if (!user || user.organizationId !== organizationId) throw new EntityNotFoundError('User', id);
    this.scope.assertCanManageExisting(actor, user);
    return UserMapper.toResponse(user);
  }
}
