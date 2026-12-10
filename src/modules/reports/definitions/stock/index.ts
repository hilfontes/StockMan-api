import type { ReportDefinition } from '../../domain/report-definition';
import { stockAtDateReport } from './stock-at-date';
import { stockCurrentReport } from './stock-current';
import { stockExcessReport } from './stock-excess';
import { stockExpiryReport } from './stock-expiry';
import { stockShortageReport } from './stock-shortage';
import { stockValuationReport } from './stock-valuation';

export const STOCK_REPORTS: ReportDefinition[] = [
  stockCurrentReport,
  stockValuationReport,
  stockAtDateReport,
  stockShortageReport,
  stockExcessReport,
  stockExpiryReport,
];
