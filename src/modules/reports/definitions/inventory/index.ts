import type { ReportDefinition } from '../../domain/report-definition';
import { diferencasDeInventario } from './diferencas-de-inventario';
import { exatidaoDeInventario } from './exatidao-de-inventario';

export const INVENTORY_REPORTS: ReportDefinition[] = [diferencasDeInventario, exatidaoDeInventario];
