import type { ReportDefinition } from '../../domain/report-definition';
import { divergenciasDeRemessa } from './divergencias-de-remessa';
import { remessasEmTransito } from './remessas-em-transito';
import { remessasEntrePontos } from './remessas-entre-pontos';
import { remessasPorEstado } from './remessas-por-estado';
import { tempoDeTramitacao } from './tempo-de-tramitacao';

export const TRANSFERS_REPORTS: ReportDefinition[] = [
  remessasPorEstado,
  remessasEntrePontos,
  tempoDeTramitacao,
  divergenciasDeRemessa,
  remessasEmTransito,
];
