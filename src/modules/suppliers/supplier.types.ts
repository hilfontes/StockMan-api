import { RecordStatus } from '@/shared/domain/auth-context';

export const SUPPLIER_REPOSITORY = Symbol('ISupplierRepository');

export interface SupplierData {
  code: string;
  name: string;
  nif: string;
  address: string | null;
  country: string | null;
  province: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  leadTimeDays: number | null;
  notes: string | null;
}

export interface SupplierRecord extends SupplierData {
  id: string;
  organizationId: string;
  status: RecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface SupplierListRow extends SupplierRecord {
  productCount: number;
  lastReceiptAt: Date | null;
}

export interface ISupplierRepository {
  list(f: { organizationId: string; search?: string; status?: RecordStatus; page: number; pageSize: number }): Promise<{ items: SupplierListRow[]; total: number }>;
  find(organizationId: string, id: string): Promise<SupplierRecord | null>;
  nextCode(organizationId: string): Promise<string>;
  create(organizationId: string, data: SupplierData): Promise<SupplierRecord>;
  update(organizationId: string, id: string, data: Partial<SupplierData>): Promise<SupplierRecord>;
  changeStatus(organizationId: string, id: string, status: RecordStatus): Promise<SupplierRecord>;
}
