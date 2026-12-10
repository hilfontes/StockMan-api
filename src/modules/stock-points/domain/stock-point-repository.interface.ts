import { RecordStatus } from '@/shared/domain/auth-context';
import { StockPoint, StockPointType } from './stock-point.entity';

export const STOCK_POINT_REPOSITORY = Symbol('IStockPointRepository');

export interface StockPointListRow {
  id: string;
  code: string;
  name: string;
  type: StockPointType;
  businessUnitId: string;
  businessUnitName: string;
  province: string | null;
  municipality: string | null;
  responsibleName: string | null;
  status: RecordStatus;
  productCount: number;
  stockValue: number;
  lowStockCount: number;
}

export interface IStockPointRepository {
  findById(organizationId: string, id: string): Promise<StockPoint | null>;
  list(filter: {
    organizationId: string;
    ids: string[] | null;
    businessUnitId?: string;
    search?: string;
    status?: RecordStatus;
    page: number;
    pageSize: number;
  }): Promise<{ items: StockPointListRow[]; total: number }>;
  save(point: StockPoint): Promise<void>;
  hasStock(id: string): Promise<boolean>;
  hasMovements(id: string): Promise<boolean>;
  countPendingTransfers(id: string): Promise<number>;
}
