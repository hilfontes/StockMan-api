import { Prisma } from '@prisma/client';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import {
  addDays,
  localDate,
  num,
  pct,
  periodBounds,
  round,
  sqlDateInPeriod,
  sqlInPeriod,
  sqlTimestamp,
  sqlUuidArray,
} from '../transfers/report-helpers';
import { periodDays, turnoverOf } from './turnover';

/** Motivos de ajuste considerados "quebra" */
const BREAKAGE_REASONS = Prisma.raw(`('BREAKAGE','THEFT','EXPIRED')`);

type Row = Record<string, unknown> & { businessUnitId: string };

export const indicadoresPorUn: ReportDefinition = {
  key: 'indicadores-por-un',
  theme: 'MANAGEMENT',
  title: 'Indicadores por UN',
  description:
    'Comparativo entre as Unidades de Negócio da Organização, considerando só os pontos de stock visíveis ao ' +
    'utilizador (o Administrador da UN vê apenas a sua UN). Valor do stock = Σ quantidade atual × preço de custo. ' +
    'Ruturas = produtos/ponto com quantidade ≤ 0; stock baixo = quantidade > 0 e ≤ mínimo (como no Dashboard). ' +
    'Saídas = valor de todos os movimentos de saída do período exceto estornos, ao preço de custo atual. Rotação = saídas ÷ ' +
    'stock médio do período, com stock médio = (stock inicial + final) ÷ 2 reconstruídos a partir do stock atual e dos ' +
    'movimentos posteriores, ao preço de custo atual (mesma regra do relatório Rotação de Stock); cobertura (dias) = ' +
    'stock médio ÷ saídas médias diárias. Quebras, ajustes e diferenças de inventário ao custo de cada movimento. Quebras = saídas por ajuste com motivo ' +
    'quebra, roubo ou expirado; ajustes de saída = todas as saídas por ajuste; diferenças de inventário = valor líquido ' +
    'das regularizações de inventário — tudo no período. Receções = valor das receções de fornecedor confirmadas no ' +
    'período. Em trânsito = remessas expedidas para pontos da UN ainda não recebidas (agora), e quantas estão em atraso.',
  roles: ['SUPER_ADMIN', 'BU_ADMIN', 'VIEWER'],
  filters: { period: 'required', defaultPeriodDays: 30 },
  async run(ctx): Promise<ReportResult> {
    const { scope } = ctx;
    const ids = sqlUuidArray(scope.stockPointIds);
    const org = Prisma.sql`${scope.organizationId}::uuid`;
    const today = scope.today ?? localDate(new Date(), scope.timeZone);
    const to = ctx.filters.to ?? today;
    const from = ctx.filters.from ?? addDays(to, -29);
    const period = { from, to };
    const bounds = periodBounds(period, scope.timeZone);
    const days = periodDays(from, to);

    const [units, stock, movements, adjustments, receipts, transit] = await Promise.all([
      ctx.prisma.$queryRaw<{ id: string; name: string; points: number }[]>`
        SELECT bu.id, bu.name, COUNT(sp.id)::int AS points
        FROM business_units bu JOIN stock_points sp ON sp."businessUnitId" = bu.id
        WHERE bu."organizationId" = ${org} AND sp.id = ANY(${ids})
        GROUP BY bu.id, bu.name ORDER BY bu.name`,
      ctx.prisma.$queryRaw<{ bu: string; value: number; items: number; out: number; low: number }[]>`
        SELECT sp."businessUnitId" AS bu,
               COALESCE(SUM(sb.quantity * p."costPrice"), 0)::float8 AS value,
               COUNT(*)::int AS items,
               COUNT(*) FILTER (WHERE sb.quantity <= 0)::int AS out,
               COUNT(*) FILTER (WHERE sb.quantity > 0 AND sb.quantity <= COALESCE(sb."minStock", p."defaultMinStock"))::int AS low
        FROM stock_balances sb
        JOIN products p ON p.id = sb."productId"
        JOIN stock_points sp ON sp.id = sb."stockPointId"
        WHERE sb."organizationId" = ${org} AND sb."stockPointId" = ANY(${ids})
        GROUP BY 1`,
      ctx.prisma.$queryRaw<{ bu: string; consumption: number; net_since_start: number; net_since_end: number; inventory_net: number }[]>`
        SELECT sp."businessUnitId" AS bu,
               COALESCE(SUM(m.quantity * p."costPrice") FILTER (
                 WHERE m.direction = 'OUT' AND m.type <> 'REVERSAL' AND ${sqlInPeriod(Prisma.sql`m."createdAt"`, bounds)}), 0)::float8 AS consumption,
               COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN 1 ELSE -1 END * m.quantity * p."costPrice")
                 FILTER (WHERE m."createdAt" >= ${sqlTimestamp(bounds.start!)}), 0)::float8 AS net_since_start,
               COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN 1 ELSE -1 END * m.quantity * p."costPrice")
                 FILTER (WHERE m."createdAt" >= ${sqlTimestamp(bounds.end!)}), 0)::float8 AS net_since_end,
               COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN 1 ELSE -1 END * m.quantity * m."unitCost")
                 FILTER (WHERE m.type = 'INVENTORY_ADJUSTMENT' AND ${sqlInPeriod(Prisma.sql`m."createdAt"`, bounds)}), 0)::float8 AS inventory_net
        FROM stock_movements m
        JOIN products p ON p.id = m."productId"
        JOIN stock_points sp ON sp.id = m."stockPointId"
        WHERE m."organizationId" = ${org} AND m."stockPointId" = ANY(${ids}) AND m."createdAt" >= ${sqlTimestamp(bounds.start!)}
        GROUP BY 1`,
      ctx.prisma.$queryRaw<{ bu: string; breakage: number; adjustments_out: number }[]>`
        SELECT sp."businessUnitId" AS bu,
               COALESCE(SUM(m.quantity * m."unitCost") FILTER (WHERE a.reason::text IN ${BREAKAGE_REASONS}), 0)::float8 AS breakage,
               COALESCE(SUM(m.quantity * m."unitCost"), 0)::float8 AS adjustments_out
        FROM stock_movements m
        JOIN adjustments a ON a.id = m."documentId"
        JOIN stock_points sp ON sp.id = m."stockPointId"
        WHERE m."organizationId" = ${org} AND m."stockPointId" = ANY(${ids})
          AND m.type = 'ADJUSTMENT' AND m.direction = 'OUT'
          AND ${sqlInPeriod(Prisma.sql`m."createdAt"`, bounds)}
        GROUP BY 1`,
      ctx.prisma.$queryRaw<{ bu: string; count: number; value: number }[]>`
        SELECT sp."businessUnitId" AS bu, COUNT(DISTINCT r.id)::int AS count,
               COALESCE(SUM(l.quantity * l."unitCost"), 0)::float8 AS value
        FROM supplier_receipts r
        JOIN supplier_receipt_lines l ON l."receiptId" = r.id
        JOIN stock_points sp ON sp.id = r."stockPointId"
        WHERE r."organizationId" = ${org} AND r."stockPointId" = ANY(${ids}) AND r.status = 'CONFIRMED'
          AND ${sqlDateInPeriod(Prisma.sql`COALESCE(r."receivedDate", ((r."confirmedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${scope.timeZone})::date)`, period)}
        GROUP BY 1`,
      ctx.prisma.$queryRaw<{ bu: string; count: number; overdue: number; value: number }[]>`
        SELECT x.bu, COUNT(*)::int AS count, COUNT(*) FILTER (WHERE x.overdue)::int AS overdue, COALESCE(SUM(x.value), 0)::float8 AS value
        FROM (
          SELECT d."businessUnitId" AS bu,
                 (t."expectedArrivalDate" < ${today}::date
                   OR t."shippedAt" < (now() AT TIME ZONE 'UTC') - make_interval(days => ob."transitAlertDays")) AS overdue,
                 (SELECT SUM(tl."shippedQty" * COALESCE(tl."unitCost", p."costPrice"))
                    FROM transfer_lines tl JOIN products p ON p.id = tl."productId" WHERE tl."transferId" = t.id) AS value
          FROM transfers t
          JOIN stock_points d ON d.id = t."destinationStockPointId"
          JOIN stock_points o ON o.id = t."originStockPointId"
          JOIN business_units ob ON ob.id = o."businessUnitId"
          WHERE t."organizationId" = ${org} AND t.status = 'SHIPPED' AND t."destinationStockPointId" = ANY(${ids})
        ) x
        GROUP BY 1`,
    ]);

    const by = <T extends { bu: string }>(list: T[]) => new Map(list.map((r) => [r.bu, r]));
    const s = by(stock);
    const m = by(movements);
    const a = by(adjustments);
    const r = by(receipts);
    const t = by(transit);

    const rows: Row[] = units.slice(0, ctx.limit).map((u) => {
      const st = s.get(u.id);
      const mv = m.get(u.id);
      const stockValue = round(num(st?.value), 2);
      const items = num(st?.items);
      const consumption = round(num(mv?.consumption), 2);
      const turnover = turnoverOf({
        consumptionValue: consumption,
        currentValue: stockValue,
        netSinceStart: num(mv?.net_since_start),
        netSinceEnd: num(mv?.net_since_end),
        days,
      });
      return {
        businessUnitId: u.id,
        businessUnit: u.name,
        stockPoints: num(u.points),
        stockValue,
        items,
        outOfStock: num(st?.out),
        outOfStockPct: pct(num(st?.out), items),
        lowStock: num(st?.low),
        consumption,
        averageStockValue: turnover.averageValue,
        turnover: turnover.turnover,
        coverageDays: turnover.coverageDays,
        breakage: round(num(a.get(u.id)?.breakage), 2),
        adjustmentsOut: round(num(a.get(u.id)?.adjustments_out), 2),
        inventoryNet: round(num(mv?.inventory_net), 2),
        receipts: num(r.get(u.id)?.count),
        receiptsValue: round(num(r.get(u.id)?.value), 2),
        inTransit: num(t.get(u.id)?.count),
        inTransitOverdue: num(t.get(u.id)?.overdue),
        inTransitValue: round(num(t.get(u.id)?.value), 2),
      };
    });

    const total = (k: string) => round(rows.reduce((sum, row) => sum + num(row[k]), 0), 2);
    const totalTurnover = turnoverOf({
      consumptionValue: total('consumption'),
      currentValue: total('stockValue'),
      netSinceStart: movements.reduce((x, v) => x + num(v.net_since_start), 0),
      netSinceEnd: movements.reduce((x, v) => x + num(v.net_since_end), 0),
      days,
    });
    const totals = {
      businessUnit: 'Organização',
      stockPoints: total('stockPoints'),
      stockValue: total('stockValue'),
      items: total('items'),
      outOfStock: total('outOfStock'),
      outOfStockPct: pct(total('outOfStock'), total('items')),
      lowStock: total('lowStock'),
      consumption: total('consumption'),
      averageStockValue: totalTurnover.averageValue,
      turnover: totalTurnover.turnover,
      coverageDays: totalTurnover.coverageDays,
      breakage: total('breakage'),
      adjustmentsOut: total('adjustmentsOut'),
      inventoryNet: total('inventoryNet'),
      receipts: total('receipts'),
      receiptsValue: total('receiptsValue'),
      inTransit: total('inTransit'),
      inTransitOverdue: total('inTransitOverdue'),
      inTransitValue: total('inTransitValue'),
    };

    return {
      columns: [
        { key: 'businessUnit', label: 'Unidade de Negócio', width: 3 },
        { key: 'stockPoints', label: 'Pontos', type: 'integer', total: 'sum' },
        { key: 'stockValue', label: 'Valor do stock', type: 'money', total: 'sum' },
        { key: 'outOfStock', label: 'Ruturas', type: 'integer', total: 'sum' },
        { key: 'outOfStockPct', label: '% ruturas', type: 'percent', decimals: 1 },
        { key: 'lowStock', label: 'Stock baixo', type: 'integer', total: 'sum' },
        { key: 'consumption', label: 'Saídas (período)', type: 'money', total: 'sum' },
        { key: 'turnover', label: 'Rotação', type: 'number', decimals: 2 },
        { key: 'coverageDays', label: 'Cobertura (dias)', type: 'number', decimals: 1 },
        { key: 'breakage', label: 'Quebras', type: 'money', total: 'sum' },
        { key: 'adjustmentsOut', label: 'Ajustes de saída', type: 'money', total: 'sum' },
        { key: 'inventoryNet', label: 'Dif. inventário (líq.)', type: 'money', total: 'sum' },
        { key: 'receiptsValue', label: 'Receções fornecedor', type: 'money', total: 'sum' },
        { key: 'inTransit', label: 'Remessas em trânsito', type: 'integer', total: 'sum' },
        { key: 'inTransitOverdue', label: 'Em atraso', type: 'integer', total: 'sum' },
        { key: 'inTransitValue', label: 'Valor em trânsito', type: 'money', total: 'sum' },
      ],
      rows,
      totals,
      chart: {
        type: 'bar',
        x: 'businessUnit',
        series: [
          { key: 'stockValue', label: 'Valor do stock' },
          { key: 'consumption', label: 'Saídas' },
          { key: 'breakage', label: 'Quebras' },
        ],
      },
      kpis: [
        { label: 'Valor do stock', value: totals.stockValue, type: 'money' },
        { label: 'Ruturas', value: totals.outOfStock, type: 'integer' },
        { label: 'Rotação (período)', value: totals.turnover ?? '—', type: 'number' },
        { label: 'Quebras', value: totals.breakage, type: 'money' },
        { label: 'Remessas em trânsito', value: totals.inTransit, type: 'integer' },
      ],
      notes: [`Período: ${from} a ${to} (${days} dias). Ruturas, stock baixo, valor do stock e remessas em trânsito são à data de geração.`],
    };
  },
};
