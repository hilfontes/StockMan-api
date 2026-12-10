import { RecordStatus } from '@/shared/domain/auth-context';
import { normalizeCode, optionalText, requiredText } from '@/shared/domain/value-objects/code';
import { BusinessRuleViolationError } from '@/shared/domain/errors/domain.error';

export const STOCK_POINT_TYPES = ['CENTRAL_WAREHOUSE', 'STORE', 'DEPOT', 'MOBILE_UNIT', 'OTHER'] as const;
export type StockPointType = (typeof STOCK_POINT_TYPES)[number];

export interface StockPointProps {
  id: string;
  organizationId: string;
  businessUnitId: string;
  code: string;
  name: string;
  type: StockPointType;
  address: string | null;
  province: string | null;
  municipality: string | null;
  latitude: number | null;
  longitude: number | null;
  responsibleUserId: string | null;
  phone: string | null;
  email: string | null;
  sellable: boolean;
  canSendTransfers: boolean;
  canReceiveTransfers: boolean;
  canReceiveFromSuppliers: boolean;
  status: RecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type StockPointDetails = Partial<
  Omit<StockPointProps, 'id' | 'organizationId' | 'businessUnitId' | 'code' | 'status' | 'createdAt' | 'updatedAt'>
>;

export class StockPoint {
  private constructor(private props: StockPointProps) {}

  static create(
    input: { organizationId: string; businessUnitId: string; code: string; name: string; type: StockPointType } & StockPointDetails,
    id: string,
  ): StockPoint {
    const now = new Date();
    const sp = new StockPoint({
      id,
      organizationId: input.organizationId,
      businessUnitId: input.businessUnitId,
      code: normalizeCode(input.code, 'O código do ponto de stock'),
      name: requiredText(input.name, 'O nome'),
      type: input.type,
      address: null,
      province: null,
      municipality: null,
      latitude: null,
      longitude: null,
      responsibleUserId: null,
      phone: null,
      email: null,
      sellable: false,
      canSendTransfers: true,
      canReceiveTransfers: true,
      canReceiveFromSuppliers: true,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    });
    sp.update(input);
    return sp;
  }

  static restore(props: StockPointProps): StockPoint {
    return new StockPoint({ ...props });
  }

  update(changes: StockPointDetails): void {
    const p = this.props;
    if (changes.name !== undefined) p.name = requiredText(changes.name, 'O nome');
    if (changes.type !== undefined) p.type = changes.type;
    for (const key of ['address', 'province', 'municipality', 'phone', 'email'] as const) {
      if (changes[key] !== undefined) p[key] = optionalText(changes[key]);
    }
    for (const key of ['latitude', 'longitude', 'responsibleUserId'] as const) {
      if (changes[key] !== undefined) (p[key] as unknown) = changes[key] ?? null;
    }
    for (const key of ['sellable', 'canSendTransfers', 'canReceiveTransfers', 'canReceiveFromSuppliers'] as const) {
      if (changes[key] !== undefined) p[key] = Boolean(changes[key]);
    }
    p.updatedAt = new Date();
  }

  changeCode(code: string): void {
    this.props.code = normalizeCode(code, 'O código do ponto de stock');
    this.props.updatedAt = new Date();
  }

  /** UC-S02 A3 — só com stock a zero e sem documentos pendentes. */
  deactivate(check: { hasStock: boolean; pendingTransfers: number }): void {
    if (check.hasStock) {
      throw new BusinessRuleViolationError(
        'O ponto ainda tem stock. Crie uma remessa para transferir o stock remanescente antes de desativar.',
        'STOCK_POINT_HAS_STOCK',
      );
    }
    if (check.pendingTransfers > 0) {
      throw new BusinessRuleViolationError(
        `Existem ${check.pendingTransfers} remessa(s) em curso com este ponto`,
        'STOCK_POINT_HAS_PENDING_TRANSFERS',
      );
    }
    this.props.status = 'INACTIVE';
    this.props.updatedAt = new Date();
  }

  activate(): void {
    this.props.status = 'ACTIVE';
    this.props.updatedAt = new Date();
  }

  get id() { return this.props.id; }
  get organizationId() { return this.props.organizationId; }
  get businessUnitId() { return this.props.businessUnitId; }
  get code() { return this.props.code; }
  get status() { return this.props.status; }
  snapshot(): StockPointProps { return { ...this.props }; }
}
