import { RecordStatus } from '@/shared/domain/auth-context';
import { BusinessUnit } from './business-unit.entity';

export const BUSINESS_UNIT_REPOSITORY = Symbol('IBusinessUnitRepository');

export interface BusinessUnitListRow {
  id: string;
  code: string;
  name: string;
  province: string | null;
  status: RecordStatus;
  stockPointCount: number;
  userCount: number;
  stockValue: number;
}

export interface IBusinessUnitRepository {
  findById(organizationId: string, id: string): Promise<BusinessUnit | null>;
  list(filter: {
    organizationId: string;
    onlyIds?: string[];
    search?: string;
    status?: RecordStatus;
    page: number;
    pageSize: number;
  }): Promise<{ items: BusinessUnitListRow[]; total: number }>;
  save(unit: BusinessUnit): Promise<void>;
  hasIssuedDocuments(id: string): Promise<boolean>;
  /** Remessas em curso com origem/destino em pontos da UN (UC-S01 A2). */
  countPendingTransfers(id: string): Promise<number>;
  /** Desativa a UN e todos os seus pontos de stock numa só transação. */
  deactivateWithStockPoints(unit: BusinessUnit): Promise<{ stockPoints: number; users: number }>;
}
