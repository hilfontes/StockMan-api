import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Paginated, paginate, PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { BusinessUnit, CONTACT_FIELDS } from '../../domain/business-unit.entity';
import {
  BusinessUnitCodeLockedError,
  BusinessUnitHasPendingDocumentsError,
} from '../../domain/business-unit.errors';
import {
  BUSINESS_UNIT_REPOSITORY,
  BusinessUnitListRow,
  IBusinessUnitRepository,
} from '../../domain/business-unit-repository.interface';
import {
  BusinessUnitResponseDto,
  CreateBusinessUnitDto,
  UpdateBusinessUnitDto,
} from '../dtos/business-unit.dtos';

export function toBusinessUnitResponse(bu: BusinessUnit): BusinessUnitResponseDto {
  const { updatedAt: _u, ...rest } = bu.snapshot();
  return rest;
}

async function loadAccessible(
  repo: IBusinessUnitRepository,
  actor: AuthContext,
  id: string,
): Promise<BusinessUnit> {
  const organizationId = AccessPolicy.organizationOf(actor);
  const bu = await repo.findById(organizationId, id);
  if (!bu || !AccessPolicy.canAccessBusinessUnit(actor, id)) throw new EntityNotFoundError('BusinessUnit', id);
  return bu;
}

/** UC-S01 — Criar UN (Super Admin de UN, dentro da sua Organização). */
@Injectable()
export class CreateBusinessUnitUseCase {
  constructor(
    @Inject(BUSINESS_UNIT_REPOSITORY) private readonly units: IBusinessUnitRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, dto: CreateBusinessUnitDto): Promise<BusinessUnitResponseDto> {
    AccessPolicy.assertSuperAdmin(actor);
    const organizationId = AccessPolicy.organizationOf(actor);
    const bu = BusinessUnit.create({ ...dto, organizationId }, randomUUID());
    await this.units.save(bu);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'BUSINESS_UNIT_CREATED',
      entityType: 'BusinessUnit',
      entityId: bu.id,
      after: bu.snapshot(),
    });
    return toBusinessUnitResponse(bu);
  }
}

/** UC-S01 A1 — Editar UN. O Admin da UN só altera contactos da sua UN. */
@Injectable()
export class UpdateBusinessUnitUseCase {
  constructor(
    @Inject(BUSINESS_UNIT_REPOSITORY) private readonly units: IBusinessUnitRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, dto: UpdateBusinessUnitDto): Promise<BusinessUnitResponseDto> {
    AccessPolicy.assertCanManageBusinessUnit(actor, id);
    const bu = await loadAccessible(this.units, actor, id);
    if (actor.role !== 'SUPER_ADMIN') {
      const forbidden = Object.keys(dto).filter(
        (k) => dto[k as keyof UpdateBusinessUnitDto] !== undefined && !(CONTACT_FIELDS as readonly string[]).includes(k),
      );
      if (forbidden.length) throw new AccessDeniedError('O Administrador da UN só pode alterar os contactos da UN');
    }
    const before = bu.snapshot();
    if (dto.code !== undefined && dto.code.trim().toUpperCase() !== bu.code) {
      if (await this.units.hasIssuedDocuments(id)) throw new BusinessUnitCodeLockedError();
      bu.changeCode(dto.code);
    }
    const { code: _code, ...details } = dto;
    bu.update(details);
    await this.units.save(bu);
    await this.audit.record({
      organizationId: bu.organizationId,
      userId: actor.userId,
      action: 'BUSINESS_UNIT_UPDATED',
      entityType: 'BusinessUnit',
      entityId: id,
      before,
      after: bu.snapshot(),
    });
    return toBusinessUnitResponse(bu);
  }
}

/** UC-S01 A2/A3 — Desativar (sem remessas em curso; desativa os pontos) / reativar. */
@Injectable()
export class ChangeBusinessUnitStatusUseCase {
  constructor(
    @Inject(BUSINESS_UNIT_REPOSITORY) private readonly units: IBusinessUnitRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<BusinessUnitResponseDto> {
    AccessPolicy.assertSuperAdmin(actor);
    const bu = await loadAccessible(this.units, actor, id);
    let impact: { stockPoints: number; users: number } | undefined;
    if (status === 'INACTIVE') {
      const pending = await this.units.countPendingTransfers(id);
      if (pending > 0) throw new BusinessUnitHasPendingDocumentsError([`${pending} remessa(s) em curso`]);
      bu.changeStatus('INACTIVE');
      impact = await this.units.deactivateWithStockPoints(bu);
    } else {
      bu.changeStatus('ACTIVE'); // pontos e utilizadores mantêm-se como estão (UC-S01 A3)
      await this.units.save(bu);
    }
    await this.audit.record({
      organizationId: bu.organizationId,
      userId: actor.userId,
      action: status === 'INACTIVE' ? 'BUSINESS_UNIT_DEACTIVATED' : 'BUSINESS_UNIT_REACTIVATED',
      entityType: 'BusinessUnit',
      entityId: id,
      after: { status, impact },
    });
    return toBusinessUnitResponse(bu);
  }
}

/** UC-S01 — Lista: Super Admin vê todas as UN da Organização; restantes, a sua. */
@Injectable()
export class ListBusinessUnitsUseCase {
  constructor(@Inject(BUSINESS_UNIT_REPOSITORY) private readonly units: IBusinessUnitRepository) {}

  async execute(actor: AuthContext, query: PaginationQueryDto): Promise<Paginated<BusinessUnitListRow>> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const onlyIds = AccessPolicy.seesAllBusinessUnits(actor) ? undefined : [actor.businessUnitId ?? ''];
    const { items, total } = await this.units.list({ organizationId, onlyIds, ...query });
    return paginate(items, total, query);
  }
}

@Injectable()
export class GetBusinessUnitUseCase {
  constructor(@Inject(BUSINESS_UNIT_REPOSITORY) private readonly units: IBusinessUnitRepository) {}

  async execute(actor: AuthContext, id: string): Promise<BusinessUnitResponseDto> {
    return toBusinessUnitResponse(await loadAccessible(this.units, actor, id));
  }
}
