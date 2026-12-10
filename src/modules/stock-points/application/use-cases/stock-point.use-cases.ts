import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IOrgStructureReader, ORG_STRUCTURE_READER } from '@/shared/application/ports/org-structure.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { BusinessRuleViolationError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { StockPoint } from '../../domain/stock-point.entity';
import {
  IStockPointRepository,
  STOCK_POINT_REPOSITORY,
  StockPointListRow,
} from '../../domain/stock-point-repository.interface';
import {
  CreateStockPointDto,
  ListStockPointsQueryDto,
  StockPointResponseDto,
  UpdateStockPointDto,
} from '../dtos/stock-point.dtos';

export function toStockPointResponse(sp: StockPoint): StockPointResponseDto {
  const { updatedAt: _u, ...rest } = sp.snapshot();
  return rest;
}

/** UC-S02 — Criar Ponto de Stock numa UN da Organização. */
@Injectable()
export class CreateStockPointUseCase {
  constructor(
    @Inject(STOCK_POINT_REPOSITORY) private readonly points: IStockPointRepository,
    @Inject(ORG_STRUCTURE_READER) private readonly structure: IOrgStructureReader,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, dto: CreateStockPointDto): Promise<StockPointResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageBusinessUnit(actor, dto.businessUnitId);
    const bu = await this.structure.findBusinessUnit(organizationId, dto.businessUnitId);
    if (!bu) throw new EntityNotFoundError('BusinessUnit', dto.businessUnitId);
    if (bu.status !== 'ACTIVE') {
      throw new BusinessRuleViolationError('Não é possível criar pontos numa UN inativa', 'BUSINESS_UNIT_INACTIVE');
    }
    const sp = StockPoint.create({ ...dto, organizationId }, randomUUID());
    await this.points.save(sp);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'STOCK_POINT_CREATED',
      entityType: 'StockPoint',
      entityId: sp.id,
      after: sp.snapshot(),
    });
    return toStockPointResponse(sp);
  }
}

/** UC-S02 A1 — Editar (UN nunca muda; código só sem movimentos). */
@Injectable()
export class UpdateStockPointUseCase {
  constructor(
    @Inject(STOCK_POINT_REPOSITORY) private readonly points: IStockPointRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, dto: UpdateStockPointDto): Promise<StockPointResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const sp = await this.points.findById(organizationId, id);
    if (!sp) throw new EntityNotFoundError('StockPoint', id);
    AccessPolicy.assertCanManageBusinessUnit(actor, sp.businessUnitId);

    const before = sp.snapshot();
    if (dto.code !== undefined && dto.code.trim().toUpperCase() !== sp.code) {
      if (await this.points.hasMovements(id)) {
        throw new BusinessRuleViolationError('O código não pode mudar: o ponto já tem movimentos', 'STOCK_POINT_CODE_LOCKED');
      }
      sp.changeCode(dto.code);
    }
    const { code: _code, ...details } = dto;
    sp.update(details);
    await this.points.save(sp);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'STOCK_POINT_UPDATED',
      entityType: 'StockPoint',
      entityId: id,
      before,
      after: sp.snapshot(),
    });
    return toStockPointResponse(sp);
  }
}

/** UC-S02 A3 — Desativar (stock a zero, sem remessas em curso) / reativar. */
@Injectable()
export class ChangeStockPointStatusUseCase {
  constructor(
    @Inject(STOCK_POINT_REPOSITORY) private readonly points: IStockPointRepository,
    @Inject(ORG_STRUCTURE_READER) private readonly structure: IOrgStructureReader,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<StockPointResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const sp = await this.points.findById(organizationId, id);
    if (!sp) throw new EntityNotFoundError('StockPoint', id);
    AccessPolicy.assertCanManageBusinessUnit(actor, sp.businessUnitId);

    if (status === 'INACTIVE') {
      sp.deactivate({
        hasStock: await this.points.hasStock(id),
        pendingTransfers: await this.points.countPendingTransfers(id),
      });
    } else {
      const bu = await this.structure.findBusinessUnit(organizationId, sp.businessUnitId);
      if (bu?.status !== 'ACTIVE') {
        throw new BusinessRuleViolationError('Reative primeiro a Unidade de Negócio', 'BUSINESS_UNIT_INACTIVE');
      }
      sp.activate();
    }
    await this.points.save(sp);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: status === 'INACTIVE' ? 'STOCK_POINT_DEACTIVATED' : 'STOCK_POINT_REACTIVATED',
      entityType: 'StockPoint',
      entityId: id,
    });
    return toStockPointResponse(sp);
  }
}

/** UC-S02 — Lista dos pontos visíveis ao utilizador (todos os perfis). */
@Injectable()
export class ListStockPointsUseCase {
  constructor(
    @Inject(STOCK_POINT_REPOSITORY) private readonly points: IStockPointRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
  ) {}

  async execute(actor: AuthContext, query: ListStockPointsQueryDto): Promise<Paginated<StockPointListRow>> {
    const organizationId = AccessPolicy.organizationOf(actor);
    // Gestores da UN veem também pontos inativos da sua UN; o âmbito restringe os restantes.
    const canManage = actor.role === 'SUPER_ADMIN' || actor.role === 'BU_ADMIN';
    let ids: string[] | null = null;
    if (!canManage) ids = await this.scope.resolve(actor, { businessUnitId: query.businessUnitId });
    const businessUnitId =
      actor.role === 'BU_ADMIN' ? (actor.businessUnitId ?? undefined) : query.businessUnitId;
    const { items, total } = await this.points.list({ organizationId, ids, ...query, businessUnitId });
    return paginate(items, total, query);
  }
}

@Injectable()
export class GetStockPointUseCase {
  constructor(
    @Inject(STOCK_POINT_REPOSITORY) private readonly points: IStockPointRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
  ) {}

  async execute(actor: AuthContext, id: string): Promise<StockPointResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const sp = await this.points.findById(organizationId, id);
    if (!sp) throw new EntityNotFoundError('StockPoint', id);
    const manages = actor.role === 'SUPER_ADMIN' || (actor.role === 'BU_ADMIN' && actor.businessUnitId === sp.businessUnitId);
    if (!manages && !(await this.scope.resolve(actor)).includes(id)) throw new EntityNotFoundError('StockPoint', id);
    return toStockPointResponse(sp);
  }
}
