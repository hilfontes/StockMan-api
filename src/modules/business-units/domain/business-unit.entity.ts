import { RecordStatus } from '@/shared/domain/auth-context';
import { normalizeCode, optionalText, requiredText } from '@/shared/domain/value-objects/code';
import { BusinessUnitAlreadyInStatusError } from './business-unit.errors';

export interface BusinessUnitProps {
  id: string;
  organizationId: string;
  code: string;
  name: string;
  nif: string | null;
  address: string | null;
  province: string | null;
  municipality: string | null;
  phone: string | null;
  email: string | null;
  managerUserId: string | null;
  currency: string;
  requiresInternalTransferApproval: boolean;
  /** UC-T05 4.1 — a quantidade expedida fica oculta na conferência. */
  blindReceiving: boolean;
  /** UC-T03 A5 — permite que o criador aprove a própria remessa (fica auditado). */
  allowSelfApproval: boolean;
  /** UC-T09 2.2 — gestores de outros pontos veem a quantidade em stock dos pontos desta UN nas requisições. */
  requisitionStockVisible: boolean;
  /** UC-T09 2.2 — o mesmo para os Operadores de outros pontos. */
  requisitionStockVisibleToOperators: boolean;
  /** UC-T08 4.1 / A2 — variação de custo (%) acima da qual a receção requer aprovação. */
  costVarianceAlertPct: number;
  /** UC-T08 4.2 — validade mínima aceitável (dias) na receção de fornecedor. */
  minShelfLifeDays: number;
  /** UC-T01 A3 — dias em trânsito a partir dos quais a remessa é assinalada como atrasada. */
  transitAlertDays: number;
  /** UC-S09 6 — valor abaixo do qual um ajuste é aplicado sem aprovação (0 = exige sempre). */
  adjustmentAutoApproveLimit: number;
  /** UC-S08 10 — valor das diferenças acima do qual a regularização exige aprovação do Admin da UN. */
  inventoryApprovalLimit: number;
  /** UC-S08 7 — tolerância (%) acima da qual as diferenças são destacadas. */
  inventoryTolerancePct: number;
  /** UC-T10 5 — valor acima do qual a devolução a fornecedor exige aprovação do Admin da UN. */
  returnApprovalLimit: number;
  /** UC-T10 Retorno 3 — retorno à origem por "Danificado"/"Enviado por engano" dispensa aprovação. */
  returnAutoApproveTransfers: boolean;
  /** UC-S16 — taxa de IVA por omissão nas vendas (%), quando o produto não tem a sua. */
  saleTaxRate: number;
  /** UC-S16 — os preços de venda já incluem o IVA. */
  salePricesIncludeTax: boolean;
  status: RecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type BusinessUnitDetails = Partial<
  Pick<
    BusinessUnitProps,
    'name' | 'nif' | 'address' | 'province' | 'municipality' | 'phone' | 'email' | 'managerUserId' | 'currency' | 'requiresInternalTransferApproval'
    | 'blindReceiving' | 'allowSelfApproval' | 'requisitionStockVisible' | 'requisitionStockVisibleToOperators' | 'costVarianceAlertPct' | 'minShelfLifeDays' | 'transitAlertDays'
    | 'adjustmentAutoApproveLimit' | 'inventoryApprovalLimit' | 'inventoryTolerancePct' | 'returnApprovalLimit' | 'returnAutoApproveTransfers'
    | 'saleTaxRate' | 'salePricesIncludeTax'
  >
>;

/** Campos que o Administrador da UN pode alterar na sua UN (UC-S01). */
export const CONTACT_FIELDS = ['address', 'province', 'municipality', 'phone', 'email'] as const;

export class BusinessUnit {
  private constructor(private props: BusinessUnitProps) {}

  static create(input: { organizationId: string; code: string; name: string } & BusinessUnitDetails, id: string): BusinessUnit {
    const now = new Date();
    const bu = new BusinessUnit({
      id,
      organizationId: input.organizationId,
      code: normalizeCode(input.code, 'O código da UN'),
      name: requiredText(input.name, 'O nome'),
      nif: null,
      address: null,
      province: null,
      municipality: null,
      phone: null,
      email: null,
      managerUserId: null,
      currency: 'AOA',
      requiresInternalTransferApproval: true,
      blindReceiving: false,
      allowSelfApproval: false,
      requisitionStockVisible: false,
      requisitionStockVisibleToOperators: false,
      costVarianceAlertPct: 10,
      minShelfLifeDays: 30,
      transitAlertDays: 3,
      adjustmentAutoApproveLimit: 0,
      inventoryApprovalLimit: 100000,
      inventoryTolerancePct: 5,
      returnApprovalLimit: 100000,
      returnAutoApproveTransfers: true,
      saleTaxRate: 14,
      salePricesIncludeTax: true,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    });
    bu.update(input);
    return bu;
  }

  static restore(props: BusinessUnitProps): BusinessUnit {
    return new BusinessUnit({ ...props });
  }

  update(changes: BusinessUnitDetails): void {
    const p = this.props;
    if (changes.name !== undefined) p.name = requiredText(changes.name, 'O nome');
    for (const key of ['nif', 'address', 'province', 'municipality', 'phone', 'email'] as const) {
      if (changes[key] !== undefined) p[key] = optionalText(changes[key]);
    }
    if (changes.managerUserId !== undefined) p.managerUserId = changes.managerUserId;
    if (changes.currency) p.currency = changes.currency.trim().toUpperCase();
    if (changes.requiresInternalTransferApproval !== undefined) {
      p.requiresInternalTransferApproval = changes.requiresInternalTransferApproval;
    }
    if (changes.blindReceiving !== undefined) p.blindReceiving = changes.blindReceiving;
    if (changes.allowSelfApproval !== undefined) p.allowSelfApproval = changes.allowSelfApproval;
    if (changes.requisitionStockVisible !== undefined) p.requisitionStockVisible = changes.requisitionStockVisible;
    if (changes.requisitionStockVisibleToOperators !== undefined) {
      p.requisitionStockVisibleToOperators = changes.requisitionStockVisibleToOperators;
    }
    if (changes.costVarianceAlertPct !== undefined) p.costVarianceAlertPct = changes.costVarianceAlertPct;
    if (changes.minShelfLifeDays !== undefined) p.minShelfLifeDays = changes.minShelfLifeDays;
    if (changes.transitAlertDays !== undefined) p.transitAlertDays = changes.transitAlertDays;
    for (const key of ['adjustmentAutoApproveLimit', 'inventoryApprovalLimit', 'inventoryTolerancePct', 'returnApprovalLimit'] as const) {
      if (changes[key] !== undefined) p[key] = changes[key];
    }
    if (changes.returnAutoApproveTransfers !== undefined) p.returnAutoApproveTransfers = changes.returnAutoApproveTransfers;
    if (changes.saleTaxRate !== undefined) p.saleTaxRate = changes.saleTaxRate;
    if (changes.salePricesIncludeTax !== undefined) p.salePricesIncludeTax = changes.salePricesIncludeTax;
    p.updatedAt = new Date();
  }

  /** O código só muda enquanto não houver documentos emitidos com ele (UC-S01 A1). */
  changeCode(code: string): void {
    this.props.code = normalizeCode(code, 'O código da UN');
    this.props.updatedAt = new Date();
  }

  changeStatus(status: RecordStatus): void {
    if (this.props.status === status) throw new BusinessUnitAlreadyInStatusError(status);
    this.props.status = status;
    this.props.updatedAt = new Date();
  }

  get id() { return this.props.id; }
  get organizationId() { return this.props.organizationId; }
  get code() { return this.props.code; }
  get name() { return this.props.name; }
  get status() { return this.props.status; }
  snapshot(): BusinessUnitProps { return { ...this.props }; }
}
