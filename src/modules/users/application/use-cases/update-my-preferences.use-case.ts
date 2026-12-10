import { Inject, Injectable } from '@nestjs/common';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { IUserRepository, USER_REPOSITORY } from '../../domain/user-repository.interface';
import { UpdatePreferencesDto, UserResponseDto } from '../dtos/user.dtos';
import { UserMapper } from '../user.mapper';

/** UC-S13 — guarda tema/idioma no perfil (sincroniza entre dispositivos). */
@Injectable()
export class UpdateMyPreferencesUseCase {
  constructor(@Inject(USER_REPOSITORY) private readonly users: IUserRepository) {}

  async execute(actor: AuthContext, dto: UpdatePreferencesDto): Promise<UserResponseDto> {
    const user = await this.users.findById(actor.userId);
    if (!user) throw new EntityNotFoundError('User', actor.userId);
    user.updatePreferences(dto);
    await this.users.save(user);
    return UserMapper.toResponse(user);
  }
}
