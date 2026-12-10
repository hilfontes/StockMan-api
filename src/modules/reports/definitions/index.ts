import type { ReportDefinition } from '../domain/report-definition';
import { INVENTORY_REPORTS } from './inventory';
import { MANAGEMENT_REPORTS } from './management';
import { MOVEMENTS_REPORTS } from './movements';
import { RECEIPTS_REPORTS } from './receipts';
import { STOCK_REPORTS } from './stock';
import { TRANSFERS_REPORTS } from './transfers';

/** Catálogo de relatórios (UC-S12), pela ordem de apresentação. */
export const REPORT_DEFINITIONS: ReportDefinition[] = [
  ...STOCK_REPORTS,
  ...MOVEMENTS_REPORTS,
  ...TRANSFERS_REPORTS,
  ...RECEIPTS_REPORTS,
  ...INVENTORY_REPORTS,
  ...MANAGEMENT_REPORTS,
];
