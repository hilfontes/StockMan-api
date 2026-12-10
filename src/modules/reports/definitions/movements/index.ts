import type { ReportDefinition } from '../../domain/report-definition';
import { movementsAdjustmentsReport } from './movements-adjustments';
import { movementsKardexReport } from './movements-kardex';
import { movementsSummaryReport } from './movements-summary';
import { movementsTurnoverReport } from './movements-turnover';

export const MOVEMENTS_REPORTS: ReportDefinition[] = [
  movementsKardexReport,
  movementsSummaryReport,
  movementsTurnoverReport,
  movementsAdjustmentsReport,
];
