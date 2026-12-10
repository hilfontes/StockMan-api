import { Inject, Injectable } from '@nestjs/common';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext, Role } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import {
  IOrgStructureReader,
  ORG_STRUCTURE_READER,
} from '@/shared/application/ports/org-structure.port';
import { InvalidUserScopeError } from '../domain/user.errors';

/**
 * Valida que a UN e os pontos atribuídos a um utilizador pertencem à Organização do autor
 * e que o autor pode atribuir o perfil pedido (UC-S03).
 */
@Injectable()
export class UserScopeValidator {
  constructor(@Inject(ORG_STRUCTURE_READER) private readonly structure: IOrgStructureReader) {}

  async validate(
    actor: AuthContext,
    target: { role: Role; businessUnitId: string | null; allStockPoints: boolean; stockPointIds: string[] },
  ): Promise<void> {
    const organizationId = AccessPolicy.organizationOf(actor);

    if (target.role === 'SUPER_ADMIN') {
      AccessPolicy.assertSuperAdmin(actor); // só um Super Admin de UN cria outro (UC-S15)
      return;
    }
    if (!target.businessUnitId) {
      throw new InvalidUserScopeError('O utilizador tem de pertencer a uma Unidade de Negócio');
    }
    AccessPolicy.assertCanManageBusinessUnit(actor, target.businessUnitId);

    const bu = await this.structure.findBusinessUnit(organizationId, target.businessUnitId);
    if (!bu) throw new EntityNotFoundError('BusinessUnit', target.businessUnitId);
    if (bu.status !== 'ACTIVE') throw new InvalidUserScopeError('A Unidade de Negócio está inativa');

    if (!target.allStockPoints) {
      const points = await this.structure.findStockPoints(organizationId, target.stockPointIds);
      const valid = points.filter((p) => p.businessUnitId === target.businessUnitId);
      if (valid.length !== target.stockPointIds.length) {
        throw new InvalidUserScopeError('Os pontos de stock têm de pertencer à Unidade de Negócio do utilizador');
      }
    }
  }

  /** O Admin da UN não gere Super Admins nem utilizadores de outras UN. */
  assertCanManageExisting(actor: AuthContext, target: { role: Role; organizationId: string | null; businessUnitId: string | null }): void {
    const organizationId = AccessPolicy.organizationOf(actor);
    if (target.organizationId !== organizationId) throw new EntityNotFoundError('User', '');
    if (target.role === 'SUPER_ADMIN') {
      AccessPolicy.assertSuperAdmin(actor);
      return;
    }
    if (!target.businessUnitId) throw new AccessDeniedError();
    AccessPolicy.assertCanManageBusinessUnit(actor, target.businessUnitId);
  }
}
