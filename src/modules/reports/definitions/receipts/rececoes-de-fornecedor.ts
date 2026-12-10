import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import {
  monthLabel,
  num,
  pct,
  round,
  sqlDateInPeriod,
  sqlProductFilter,
  sqlUuidArray,
} from '../transfers/report-helpers';

interface Raw {
  key: string;
  label: string;
  extra: string | null;
  receipts: number;
  suppliers: number;
  lines: number;
  quantity: unknown;
  rejected: unknown;
  value: unknown;
}

export const rececoesDeFornecedor: ReportDefinition = {
  key: 'rececoes-de-fornecedor',
  theme: 'RECEIPTS',
  title: 'Receções de Fornecedor',
  description:
    'Quantidade e valor recebidos de fornecedores no período, nos pontos de stock visíveis ao utilizador. Contam só ' +
    'as receções Confirmadas (as anuladas, canceladas e previstas ficam de fora), pela data de receção do documento. ' +
    'Quantidade recebida = quantidade conforme que entrou em stock; quantidade rejeitada = danificada/rejeitada (não ' +
    'entra em stock); valor = Σ quantidade recebida × custo unitário da linha — o mesmo total do ecrã de Receção. ' +
    'Custo médio = valor ÷ quantidade recebida.',
  filters: {
    period: 'optional',
    defaultPeriodDays: 30,
    suppliers: true,
    categories: true,
    products: true,
    groupBy: { options: ['SUPPLIER', 'STOCK_POINT', 'MONTH', 'CATEGORY', 'PRODUCT'], default: 'SUPPLIER' },
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const groupBy = filters.groupBy ?? 'SUPPLIER';
    // data de receção (date) — a confirmação preenche-a quando vazia
    const receivedDate = Prisma.sql`COALESCE(r."receivedDate", ((r."confirmedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${scope.timeZone})::date)`;

    let key: Prisma.Sql;
    let label: Prisma.Sql;
    let extra: Prisma.Sql = Prisma.sql`NULL`;
    switch (groupBy) {
      case 'STOCK_POINT':
        key = Prisma.sql`sp.id::text`;
        label = Prisma.sql`sp.name`;
        extra = Prisma.sql`bu.name`;
        break;
      case 'MONTH':
        key = Prisma.sql`to_char(${receivedDate}, 'YYYY-MM')`;
        label = key;
        break;
      case 'CATEGORY':
        key = Prisma.sql`c.id::text`;
        label = Prisma.sql`c.name`;
        break;
      case 'PRODUCT':
        key = Prisma.sql`p.id::text`;
        label = Prisma.sql`p.name`;
        extra = Prisma.sql`p.sku`;
        break;
      default:
        key = Prisma.sql`s.id::text`;
        label = Prisma.sql`s.name`;
        extra = Prisma.sql`s.nif`;
    }

    const supplierCond = filters.supplierIds?.length
      ? Prisma.sql`r."supplierId" = ANY(${sqlUuidArray(filters.supplierIds)})`
      : Prisma.sql`TRUE`;

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      SELECT ${key} AS key, ${label} AS label, ${extra} AS extra,
             COUNT(DISTINCT r.id)::int AS receipts, COUNT(DISTINCT r."supplierId")::int AS suppliers,
             COUNT(l.id)::int AS lines,
             COALESCE(SUM(l.quantity), 0)::float8 AS quantity,
             COALESCE(SUM(l."rejectedQty"), 0)::float8 AS rejected,
             COALESCE(SUM(l.quantity * l."unitCost"), 0)::float8 AS value
      FROM supplier_receipts r
      JOIN supplier_receipt_lines l ON l."receiptId" = r.id
      JOIN products p ON p.id = l."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN suppliers s ON s.id = r."supplierId"
      JOIN stock_points sp ON sp.id = r."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE r."organizationId" = ${scope.organizationId}::uuid
        AND r."stockPointId" = ANY(${sqlUuidArray(scope.stockPointIds)})
        AND r.status = 'CONFIRMED'
        AND ${sqlDateInPeriod(receivedDate, filters)}
        AND ${supplierCond}
        AND ${sqlProductFilter(Prisma.sql`l."productId"`, filters)}
      GROUP BY 1, 2, 3
      ORDER BY ${groupBy === 'MONTH' ? Prisma.sql`1 ASC` : Prisma.sql`value DESC, 2 ASC`}
      LIMIT ${ctx.limit}`;

    const totalValue = raw.reduce((s, r) => s + num(r.value), 0);
    const rows = raw.map((r) => {
      const quantity = num(r.quantity);
      const value = round(num(r.value), 2);
      return {
        key: r.key,
        ...(groupBy === 'SUPPLIER' ? { supplierId: r.key } : {}),
        label: groupBy === 'MONTH' ? monthLabel(r.label) : r.label,
        extra: r.extra,
        receipts: num(r.receipts),
        suppliers: num(r.suppliers),
        lines: num(r.lines),
        quantity: round(quantity, 3),
        rejected: round(num(r.rejected), 3),
        value,
        averageCost: quantity ? round(value / quantity, 2) : null,
        share: pct(value, totalValue),
      };
    });

    const groupColumns: ReportColumn[] =
      groupBy === 'SUPPLIER'
        ? [
            { key: 'label', label: 'Fornecedor', link: '/fornecedores/{supplierId}', width: 3 },
            { key: 'extra', label: 'NIF', width: 2 },
          ]
        : groupBy === 'STOCK_POINT'
          ? [
              { key: 'label', label: 'Ponto de stock', width: 3 },
              { key: 'extra', label: 'UN', width: 2 },
            ]
          : groupBy === 'PRODUCT'
            ? [
                { key: 'extra', label: 'SKU' },
                { key: 'label', label: 'Produto', width: 3 },
              ]
            : [{ key: 'label', label: groupBy === 'MONTH' ? 'Mês' : 'Categoria', width: 3 }];

    const sum = (k: 'quantity' | 'rejected' | 'value') => rows.reduce((s, r) => s + r[k], 0);
    const [kpi] = await ctx.prisma.$queryRaw<{ receipts: number; suppliers: number }[]>`
      SELECT COUNT(DISTINCT r.id)::int AS receipts, COUNT(DISTINCT r."supplierId")::int AS suppliers
      FROM supplier_receipts r JOIN supplier_receipt_lines l ON l."receiptId" = r.id
      WHERE r."organizationId" = ${scope.organizationId}::uuid
        AND r."stockPointId" = ANY(${sqlUuidArray(scope.stockPointIds)})
        AND r.status = 'CONFIRMED' AND ${sqlDateInPeriod(receivedDate, filters)} AND ${supplierCond}
        AND ${sqlProductFilter(Prisma.sql`l."productId"`, filters)}`;
    const received = sum('quantity');
    const rejected = sum('rejected');

    return {
      columns: [
        ...groupColumns,
        { key: 'receipts', label: 'Receções', type: 'integer' },
        ...(groupBy === 'SUPPLIER' ? [] : [{ key: 'suppliers', label: 'Fornecedores', type: 'integer' as const }]),
        { key: 'lines', label: 'Linhas', type: 'integer', total: 'sum' },
        { key: 'quantity', label: 'Qtd. recebida', type: 'number', total: 'sum' },
        { key: 'rejected', label: 'Qtd. rejeitada', type: 'number', total: 'sum' },
        { key: 'averageCost', label: 'Custo médio', type: 'money' },
        { key: 'value', label: 'Valor recebido', type: 'money', total: 'sum' },
        { key: 'share', label: '% do valor', type: 'percent', decimals: 1 },
      ],
      rows,
      totals: {
        receipts: kpi?.receipts ?? 0,
        suppliers: kpi?.suppliers ?? 0,
        lines: rows.reduce((s, r) => s + r.lines, 0),
        quantity: round(received, 3),
        rejected: round(rejected, 3),
        value: round(sum('value'), 2),
        averageCost: received ? round(sum('value') / received, 2) : null,
        share: rows.length ? 100 : null,
      },
      chart:
        groupBy === 'MONTH'
          ? { type: 'line', x: 'label', series: [{ key: 'value', label: 'Valor recebido' }] }
          : { type: 'bar', x: 'label', series: [{ key: 'value', label: 'Valor recebido' }], limit: 15 },
      kpis: [
        { label: 'Receções confirmadas', value: kpi?.receipts ?? 0, type: 'integer' },
        { label: 'Fornecedores', value: kpi?.suppliers ?? 0, type: 'integer' },
        { label: 'Quantidade recebida', value: round(received, 3), type: 'number' },
        { label: 'Valor recebido', value: round(sum('value'), 2), type: 'money' },
        { label: '% rejeitada', value: pct(rejected, received + rejected) ?? 0, type: 'percent' },
      ],
    };
  },
};
