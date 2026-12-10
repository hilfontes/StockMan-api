import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import {
  IPasswordHasher,
  ITokenGenerator,
  PASSWORD_HASHER,
  TOKEN_GENERATOR,
} from '@/shared/application/ports/security.port';
import { InvalidActivationTokenError } from '@/modules/users/domain/user.errors';
import { IUserRepository, USER_REPOSITORY } from '@/modules/users/domain/user-repository.interface';
import { assertStrongPassword } from '../../domain/auth.errors';
import { ISecurityRepository, SECURITY_REPOSITORY } from '../../domain/security-repository.interface';
import { ActivateAccountDto } from '../dtos/auth.dtos';

/** Definição da password a partir do link de ativação (convite — UC-S03 / UC-S15). */
@Injectable()
export class ActivateAccountUseCase {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: IUserRepository,
    @Inject(TOKEN_GENERATOR) private readonly tokens: ITokenGenerator,
    @Inject(PASSWORD_HASHER) private readonly hasher: IPasswordHasher,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
  ) {}

  async execute(dto: ActivateAccountDto): Promise<{ email: string }> {
    assertStrongPassword(dto.password);
    const user = await this.users.findByActivationTokenHash(this.tokens.hash(dto.token));
    if (!user || user.status === 'INACTIVE') throw new InvalidActivationTokenError();

    user.activate(await this.hasher.hash(dto.password));
    await this.users.save(user);
    await this.security.updateUser(user.id, { passwordChangedAt: new Date() });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      action: 'ACCOUNT_ACTIVATED',
      entityType: 'User',
      entityId: user.id,
    });
    return { email: user.email };
  }
}
