/**
 * Dados iniciais para desenvolvimento/demonstração.
 *
 *  - Administrador da Plataforma
 *  - Organização "Demo Market" (2 UN, 5 pontos, categorias com imagem, produtos, saldos,
 *    lotes, consumos dos últimos 30 dias, remessas em vários estados, fornecedores e receções)
 *  - Organização "Norte Distribuição" (catálogo totalmente separado, para testar o isolamento)
 *
 * Idempotente: se a organização já existir, não é recriada.
 * Palavra-passe de todos os utilizadores: variável SEED_PASSWORD (por omissão "StockMan2026").
 */
import { PrismaClient, Prisma, StockPointType, UserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { SharpCategoryImageStorage } from '../src/modules/catalog/infrastructure/sharp-category-image.storage';
import { DEFAULT_UNITS_OF_MEASURE } from '../src/modules/organizations/infrastructure/organization.prisma-repository';
import sharp from 'sharp';
import { StockLedger, nextDocumentNumber, recordEvent } from '../src/shared/infrastructure/stock/stock-ledger';

const prisma = new PrismaClient();
const PASSWORD = process.env.SEED_PASSWORD ?? 'StockMan2026';

const images = new SharpCategoryImageStorage({
  get: <T>(key: string, fallback?: T) => (process.env[key] as T | undefined) ?? fallback,
} as never);

/** PRNG determinístico (mulberry32) para que o seed gere sempre os mesmos dados. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = rng(20261209);
const pick = (min: number, max: number) => Math.round(min + random() * (max - min));

async function categoryImage(label: string, from: string, to: string): Promise<Buffer> {
  const initials = label
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
    <rect width="400" height="400" fill="url(#g)"/>
    <circle cx="200" cy="200" r="120" fill="white" fill-opacity="0.18"/>
    <text x="200" y="235" font-family="Arial, Helvetica, sans-serif" font-size="110" font-weight="700"
      fill="white" text-anchor="middle">${initials}</text></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function upsertUser(data: {
  email: string;
  name: string;
  role: UserRole;
  organizationId?: string;
  businessUnitId?: string;
  permissions?: string[];
  stockPointIds?: string[];
}) {
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  const user = await prisma.user.upsert({
    where: { email: data.email },
    update: {},
    create: {
      email: data.email,
      name: data.name,
      role: data.role,
      organizationId: data.organizationId ?? null,
      businessUnitId: data.businessUnitId ?? null,
      permissions: data.permissions ?? [],
      allStockPoints: !data.stockPointIds,
      status: 'ACTIVE',
      passwordHash,
    },
  });
  if (data.stockPointIds) {
    await prisma.userStockPoint.createMany({
      data: data.stockPointIds.map((stockPointId) => ({ userId: user.id, stockPointId })),
      skipDuplicates: true,
    });
  }
  return user;
}

interface CategorySeed {
  name: string;
  code: string;
  colors: [string, string];
  children?: { name: string; code: string }[];
  products: [name: string, unit: string, cost: number, min: number, max: number | null, expiry?: boolean][];
}

const DEMO_CATALOG: CategorySeed[] = [
  {
    name: 'Bebidas',
    code: 'BEB',
    colors: ['#2563EB', '#1E40AF'],
    children: [
      { name: 'Refrigerantes', code: 'REF' },
      { name: 'Águas', code: 'AGU' },
    ],
    products: [
      ['Água Mineral 1,5 L', 'UN', 180, 120, 600],
      ['Água com Gás 0,5 L', 'UN', 150, 60, 300],
      ['Refrigerante Cola 33 cl', 'UN', 320, 100, 500],
      ['Refrigerante Laranja 33 cl', 'UN', 300, 80, 400],
      ['Sumo de Manga 1 L', 'UN', 950, 40, 200, true],
      ['Sumo de Ananás 1 L', 'UN', 920, 40, 200, true],
    ],
  },
  {
    name: 'Mercearia',
    code: 'MER',
    colors: ['#D97706', '#92400E'],
    children: [{ name: 'Arroz e Massas', code: 'ARM' }],
    products: [
      ['Arroz Agulha 1 kg', 'PCT', 1250, 80, 400],
      ['Esparguete 500 g', 'PCT', 650, 60, 300],
      ['Feijão Manteiga 1 kg', 'PCT', 1800, 40, 200],
      ['Óleo Vegetal 1 L', 'UN', 2100, 50, 250],
      ['Açúcar Branco 1 kg', 'PCT', 980, 60, 300],
      ['Fuba de Milho 1 kg', 'PCT', 750, 80, 400],
      ['Sal Refinado 1 kg', 'PCT', 300, 30, 150],
    ],
  },
  {
    name: 'Laticínios',
    code: 'LAT',
    colors: ['#0EA5E9', '#0369A1'],
    products: [
      ['Leite UHT Meio-Gordo 1 L', 'UN', 890, 100, 500, true],
      ['Iogurte Natural 125 g', 'UN', 280, 60, 240, true],
      ['Queijo Flamengo 200 g', 'UN', 2400, 20, 100, true],
      ['Manteiga 250 g', 'UN', 1900, 25, 120, true],
    ],
  },
  {
    name: 'Limpeza',
    code: 'LIM',
    colors: ['#16A34A', '#166534'],
    products: [
      ['Detergente Loiça 1 L', 'UN', 1100, 30, 150],
      ['Lixívia 2 L', 'UN', 850, 30, 150],
      ['Detergente Roupa 3 kg', 'UN', 5200, 15, 80],
      ['Esfregões (pack 3)', 'PCT', 450, 20, 100],
    ],
  },
  {
    name: 'Higiene Pessoal',
    code: 'HIG',
    colors: ['#7C3AED', '#5B21B6'],
    products: [
      ['Sabonete 90 g', 'UN', 350, 50, 250],
      ['Pasta de Dentes 75 ml', 'UN', 780, 40, 200],
      ['Champô 400 ml', 'UN', 1650, 20, 100],
      ['Papel Higiénico (pack 12)', 'PCT', 2900, 30, 150],
    ],
  },
  {
    name: 'Frutas e Legumes',
    code: 'FRU',
    colors: ['#65A30D', '#3F6212'],
    products: [
      ['Banana (kg)', 'KG', 600, 40, 200, true],
      ['Tomate (kg)', 'KG', 900, 30, 150, true],
      ['Cebola (kg)', 'KG', 700, 30, 150, true],
      ['Batata Rena (kg)', 'KG', 650, 50, 250, true],
    ],
  },
  {
    name: 'Padaria',
    code: 'PAD',
    colors: ['#EA580C', '#9A3412'],
    products: [
      ['Pão de Forma 500 g', 'UN', 850, 30, 120, true],
      ['Bolachas Maria 200 g', 'PCT', 420, 40, 200],
    ],
  },
  {
    name: 'Congelados',
    code: 'CON',
    colors: ['#0891B2', '#155E75'],
    products: [
      ['Frango Inteiro Congelado (kg)', 'KG', 2600, 40, 200, true],
      ['Carapau Congelado (kg)', 'KG', 1900, 40, 200, true],
      ['Batata Frita Congelada 1 kg', 'PCT', 1500, 20, 100, true],
    ],
  },
];

async function seedPlatformAdmin() {
  await upsertUser({ email: 'admin@stockman.local', name: 'Administrador da Plataforma', role: 'PLATFORM_ADMIN' });
}

async function createOrganization(code: string, name: string) {
  const existing = await prisma.organization.findUnique({ where: { code } });
  if (existing) return null;
  const org = await prisma.organization.create({ data: { code, name, country: 'Angola', currency: 'AOA' } });
  await prisma.unitOfMeasure.createMany({ data: DEFAULT_UNITS_OF_MEASURE.map((u) => ({ ...u, organizationId: org.id })) });
  return org;
}

async function createBusinessUnit(organizationId: string, code: string, name: string, province: string, points: [string, string, StockPointType][]) {
  const bu = await prisma.businessUnit.create({ data: { organizationId, code, name, province } });
  const created = [];
  for (const [pCode, pName, type] of points) {
    created.push(
      await prisma.stockPoint.create({
        data: { organizationId, businessUnitId: bu.id, code: pCode, name: pName, type, province, sellable: type === 'STORE' },
      }),
    );
  }
  return { bu, points: created };
}

async function createCatalog(organizationId: string, catalog: CategorySeed[]) {
  const units = new Map(
    (await prisma.unitOfMeasure.findMany({ where: { organizationId } })).map((u) => [u.code, u.id]),
  );
  const products: { id: string; cost: number; min: number; max: number | null; expiry: boolean }[] = [];
  let order = 0;
  for (const cat of catalog) {
    const imageKey = await images.store(organizationId, await categoryImage(cat.name, ...cat.colors));
    const category = await prisma.category.create({
      data: { organizationId, name: cat.name, code: cat.code, imageKey, sortOrder: order++ },
    });
    let childOrder = 0;
    const childIds: string[] = [];
    for (const child of cat.children ?? []) {
      const c = await prisma.category.create({
        data: { organizationId, parentId: category.id, name: child.name, code: child.code, sortOrder: childOrder++ },
      });
      childIds.push(c.id);
    }
    let seq = 1;
    for (const [name, unit, cost, min, max, expiry] of cat.products) {
      const categoryId = childIds.length ? childIds[(seq - 1) % childIds.length] : category.id;
      const product = await prisma.product.create({
        data: {
          organizationId,
          categoryId,
          unitOfMeasureId: units.get(unit)!,
          sku: `${cat.code}-${String(seq).padStart(4, '0')}`,
          name,
          costPrice: cost,
          salePrice: Math.round(cost * 1.35),
          vatRate: 14,
          tracksExpiry: !!expiry,
          defaultMinStock: min,
          defaultMaxStock: max,
          hasMovements: true,
          barcodes: { create: [{ organizationId, code: `560${String(Math.floor(random() * 1e10)).padStart(10, '0')}` }] },
        },
      });
      products.push({ id: product.id, cost, min, max, expiry: !!expiry });
      seq++;
    }
  }
  return products;
}

/** Gera saldos com uma mistura realista de estados (Em Stock, Baixo, Sem Stock, Excesso). */
async function createStock(
  organizationId: string,
  userId: string,
  points: { id: string }[],
  products: { id: string; cost: number; min: number; max: number | null; expiry: boolean }[],
) {
  const now = Date.now();
  const day = 24 * 3600 * 1000;
  let doc = 1;
  for (const sp of points) {
    for (const p of products) {
      if (random() < 0.12) continue; // nem todos os produtos existem em todos os pontos
      const roll = random();
      const max = p.max ?? p.min * 4;
      const quantity =
        roll < 0.08 ? 0 : roll < 0.25 ? pick(1, p.min) : roll < 0.33 ? pick(max + 1, max * 2) : pick(p.min + 1, max);
      // Consumo dos últimos 30 dias derivado de uma cobertura-alvo (dias de stock), para que a
      // regra "cobertura > 45 dias = Excesso" só marque os produtos realmente parados.
      const coverRoll = random();
      const coverDays = coverRoll < 0.06 ? pick(1, 3) : coverRoll < 0.12 ? pick(50, 90) : pick(6, 40);
      const dailyConsumption = Math.max(quantity, p.min) / coverDays;
      const consumed = Math.max(1, Math.round(dailyConsumption * 30));
      const initial = quantity + consumed;
      const lastMovementAt = new Date(now - pick(0, 40) * day);
      await prisma.stockBalance.create({
        data: { organizationId, stockPointId: sp.id, productId: p.id, quantity, lastMovementAt },
      });
      const docId = randomUUID();
      const number = `SI-${String(doc++).padStart(5, '0')}`;
      const movements: Prisma.StockMovementCreateManyInput[] = [
        {
          organizationId,
          stockPointId: sp.id,
          productId: p.id,
          type: 'INITIAL_STOCK',
          direction: 'IN',
          quantity: initial,
          balanceAfter: initial,
          unitCost: p.cost,
          documentType: 'INITIAL_STOCK',
          documentId: docId,
          documentNumber: number,
          userId,
          createdAt: new Date(now - 35 * day),
        },
      ];
      if (consumed > 0) {
        movements.push({
          organizationId,
          stockPointId: sp.id,
          productId: p.id,
          type: 'ADJUSTMENT',
          direction: 'OUT',
          quantity: consumed,
          balanceAfter: quantity,
          unitCost: p.cost,
          // Consumo simulado: não corresponde a um documento de Ajuste (AJS) real.
          documentType: 'SEED_CONSUMPTION',
          documentId: randomUUID(),
          documentNumber: `AJ-${number.slice(3)}`,
          userId,
          createdAt: new Date(now - pick(1, 25) * day),
        });
      }
      await prisma.stockMovement.createMany({ data: movements });
      if (p.expiry && quantity > 0) {
        const first = Math.ceil(quantity / 2);
        await prisma.stockLot.createMany({
          data: [
            { organizationId, stockPointId: sp.id, productId: p.id, lotNumber: `L${pick(1000, 9999)}A`, expiryDate: new Date(now + pick(-1, 10) * day), quantity: first },
            { organizationId, stockPointId: sp.id, productId: p.id, lotNumber: `L${pick(1000, 9999)}B`, expiryDate: new Date(now + pick(20, 120) * day), quantity: quantity - first },
          ].filter((l) => l.quantity > 0),
        });
      }
    }
  }
}

type SeedPoint = { id: string; businessUnitId: string };
type SeedUnit = { bu: { id: string; code: string }; points: SeedPoint[] };

/**
 * Remessas em vários estados e receções de fornecedor, criadas com o mesmo livro de stock
 * da aplicação (movimentos, reservas e numeração coerentes com o Kardex).
 */
async function createTransfersAndReceipts(
  organizationId: string,
  ctx: {
    luanda: SeedUnit;
    benguela: SeedUnit;
    users: { superAdmin: { id: string }; adminLuanda: { id: string }; gestor: { id: string } };
    products: { id: string; cost: number; expiry: boolean }[];
  },
) {
  const [viana, talatona, kilamba] = ctx.luanda.points as [SeedPoint, SeedPoint, SeedPoint];
  const [armBenguela] = ctx.benguela.points as [SeedPoint];
  const { superAdmin, adminLuanda, gestor } = ctx.users;
  const day = 24 * 3600 * 1000;
  const now = Date.now();

  // Produtos sem validade com bom stock em Viana (origem das remessas).
  const plain = new Set(ctx.products.filter((p) => !p.expiry).map((p) => p.id));
  const rich = (
    await prisma.stockBalance.findMany({
      where: { stockPointId: viana.id, quantity: { gte: 40 } },
      orderBy: { quantity: 'desc' },
      select: { productId: true },
    })
  )
    .map((b) => b.productId)
    .filter((id) => plain.has(id));
  const cost = new Map(ctx.products.map((p) => [p.id, p.cost]));
  const take = (from: number, n: number) => rich.slice(from, from + n);

  async function transfer(input: {
    origin: SeedPoint;
    destination: SeedPoint;
    status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'AWAITING_DESTINATION' | 'SHIPPED';
    productIds: string[];
    qty: (i: number) => number;
    createdBy: string;
    approvedBy?: string;
    notes?: string;
    daysAgo: number;
  }) {
    await prisma.$transaction(async (tx) => {
      const unit = input.origin.businessUnitId === ctx.luanda.bu.id ? ctx.luanda.bu : ctx.benguela.bu;
      const inter = input.origin.businessUnitId !== input.destination.businessUnitId;
      const createdAt = new Date(now - input.daysAgo * day);
      const submitted = input.status !== 'DRAFT';
      const approved = ['APPROVED', 'AWAITING_DESTINATION', 'SHIPPED'].includes(input.status);
      const shipped = input.status === 'SHIPPED';
      const number = submitted
        ? await nextDocumentNumber(tx, { organizationId, businessUnitId: unit.id, businessUnitCode: unit.code, docType: 'REM' })
        : null;
      const lines = input.productIds.map((productId, i) => ({ productId, qty: input.qty(i) }));
      const t = await tx.transfer.create({
        data: {
          organizationId,
          number,
          type: inter ? 'INTER_UNIT' : 'INTERNAL',
          status: input.status,
          originStockPointId: input.origin.id,
          destinationStockPointId: input.destination.id,
          originBusinessUnitId: input.origin.businessUnitId,
          destinationBusinessUnitId: input.destination.businessUnitId,
          requiresDestinationApproval: inter,
          expectedShipDate: new Date(now + day),
          expectedArrivalDate: new Date(now + 2 * day),
          notes: input.notes ?? null,
          createdById: input.createdBy,
          createdAt,
          submittedAt: submitted ? createdAt : null,
          approvedById: approved ? input.approvedBy : null,
          approvedAt: approved ? createdAt : null,
          shippedById: shipped ? superAdmin.id : null,
          shippedAt: shipped ? new Date(now - day) : null,
          volumes: shipped ? 3 : null,
          transportMode: shipped ? 'OWN_VEHICLE' : null,
          vehiclePlate: shipped ? 'LD-24-87-AB' : null,
          lines: {
            create: lines.map((l, i) => ({
              lineNo: i + 1,
              productId: l.productId,
              requestedQty: l.qty,
              approvedQty: approved ? l.qty : null,
              shippedQty: shipped ? l.qty : null,
              unitCost: shipped ? cost.get(l.productId) : null,
            })),
          },
        },
      });
      const ev = (action: string, userId: string | null) =>
        recordEvent(tx, { organizationId, documentType: 'TRANSFER', documentId: t.id, action, userId });
      await ev('CREATED', input.createdBy);
      if (submitted) await ev('SUBMITTED', input.createdBy);
      if (approved) await ev(inter && input.status === 'AWAITING_DESTINATION' ? 'APPROVED_ORIGIN' : 'APPROVED', input.approvedBy ?? null);
      if (input.status === 'APPROVED' || input.status === 'AWAITING_DESTINATION') {
        await StockLedger.reserve(tx, organizationId, lines.map((l) => ({ stockPointId: input.origin.id, productId: l.productId, quantity: l.qty })));
      }
      if (shipped) {
        await StockLedger.move(
          tx,
          lines.map((l) => ({
            organizationId,
            stockPointId: input.origin.id,
            productId: l.productId,
            type: 'TRANSFER_SHIPMENT',
            direction: 'OUT',
            quantity: l.qty,
            unitCost: cost.get(l.productId) ?? 0,
            documentType: 'TRANSFER',
            documentId: t.id,
            documentNumber: number!,
            userId: superAdmin.id,
          })),
        );
        await StockLedger.ensureBalances(tx, organizationId, lines.map((l) => ({ stockPointId: input.destination.id, productId: l.productId })));
        await ev('SHIPPED', superAdmin.id);
      }
    });
  }

  await transfer({ origin: viana, destination: talatona, status: 'SHIPPED', productIds: take(0, 3), qty: (i) => 6 * (i + 1), createdBy: gestor.id, approvedBy: adminLuanda.id, daysAgo: 2 });
  await transfer({ origin: viana, destination: kilamba, status: 'SUBMITTED', productIds: take(3, 3), qty: (i) => 4 + i * 2, createdBy: gestor.id, notes: 'Reposição semanal', daysAgo: 1 });
  await transfer({ origin: viana, destination: talatona, status: 'APPROVED', productIds: take(6, 2), qty: (i) => 5 + i, createdBy: gestor.id, approvedBy: adminLuanda.id, daysAgo: 1 });
  await transfer({ origin: viana, destination: armBenguela, status: 'AWAITING_DESTINATION', productIds: take(8, 2), qty: (i) => 10 + i * 5, createdBy: gestor.id, approvedBy: adminLuanda.id, notes: 'Transferência entre UN', daysAgo: 1 });
  await transfer({ origin: viana, destination: kilamba, status: 'DRAFT', productIds: take(10, 2), qty: () => 3, createdBy: gestor.id, daysAgo: 0 });

  // Fornecedores (UC-S14) e receções (UC-T08)
  const suppliers: { id: string }[] = [];
  for (const [code, name, nif, contact] of [
    ['FOR-0001', 'Distribuidora Atlântico, Lda', '5417000001', 'Marta Neto'],
    ['FOR-0002', 'Agro Kwanza, SA', '5417000002', 'José Lopes'],
    ['FOR-0003', 'Bebidas do Sul, Lda', '5417000003', 'Rui Gaspar'],
  ] as const) {
    suppliers.push(
      await prisma.supplier.create({
        data: { organizationId, code, name, nif, contactName: contact, country: 'Angola', province: 'Luanda', leadTimeDays: 5, phone: '+244 923 000 000' },
      }),
    );
  }
  await prisma.product.updateMany({
    where: { id: { in: ctx.products.filter((_, i) => i % 3 === 0).map((p) => p.id) } },
    data: { preferredSupplierId: suppliers[0]!.id },
  });

  const confirmedLines = ctx.products.slice(0, 3).map((p, i) => ({
    productId: p.id,
    quantity: 24 * (i + 1),
    unitCost: p.cost,
    lot: p.expiry ? { lotNumber: `F${2600 + i}`, expiryDate: new Date(now + (90 + i * 30) * day) } : null,
  }));
  await prisma.$transaction(async (tx) => {
    const number = await nextDocumentNumber(tx, { organizationId, businessUnitId: ctx.luanda.bu.id, businessUnitCode: ctx.luanda.bu.code, docType: 'REC' });
    const r = await tx.supplierReceipt.create({
      data: {
        organizationId,
        businessUnitId: ctx.luanda.bu.id,
        stockPointId: viana.id,
        supplierId: suppliers[0]!.id,
        number,
        status: 'CONFIRMED',
        documentType: 'INVOICE',
        documentNumber: 'FT 2026/1187',
        documentDate: new Date(now - 3 * day),
        receivedDate: new Date(now - 3 * day),
        createdById: gestor.id,
        confirmedById: gestor.id,
        confirmedAt: new Date(now - 3 * day),
        lines: {
          create: confirmedLines.map((l, i) => ({
            lineNo: i + 1,
            productId: l.productId,
            quantity: l.quantity,
            unitCost: l.unitCost,
            lotNumber: l.lot?.lotNumber ?? null,
            expiryDate: l.lot?.expiryDate ?? null,
          })),
        },
      },
    });
    await StockLedger.move(
      tx,
      confirmedLines.map((l) => ({
        organizationId,
        stockPointId: viana.id,
        productId: l.productId,
        type: 'SUPPLIER_RECEIPT',
        direction: 'IN',
        quantity: l.quantity,
        unitCost: l.unitCost,
        documentType: 'SUPPLIER_RECEIPT',
        documentId: r.id,
        documentNumber: number,
        userId: gestor.id,
        lot: l.lot,
      })),
    );
    await recordEvent(tx, { organizationId, documentType: 'SUPPLIER_RECEIPT', documentId: r.id, action: 'CONFIRMED', userId: gestor.id, data: { number } });
  });

  const expected = await prisma.supplierReceipt.create({
    data: {
      organizationId,
      businessUnitId: ctx.luanda.bu.id,
      stockPointId: viana.id,
      supplierId: suppliers[1]!.id,
      status: 'EXPECTED',
      orderNumber: 'ENC-2026-0042',
      expectedDate: new Date(now + 3 * day),
      createdById: gestor.id,
      lines: {
        create: ctx.products.slice(3, 6).map((p, i) => ({ lineNo: i + 1, productId: p.id, expectedQty: 30 + i * 10, quantity: 0, unitCost: p.cost })),
      },
    },
  });
  await prisma.$transaction((tx) =>
    StockLedger.ensureBalances(tx, organizationId, ctx.products.slice(3, 6).map((p) => ({ stockPointId: viana.id, productId: p.id }))),
  );
  await prisma.documentEvent.create({
    data: { organizationId, documentType: 'SUPPLIER_RECEIPT', documentId: expected.id, action: 'EXPECTED_CREATED', userId: gestor.id },
  });
}

async function seedDemoOrganization() {
  const org = await createOrganization('DEMO', 'Demo Market');
  if (!org) return upgradeDemoOrganization();

  const luanda = await createBusinessUnit(org.id, 'LDA', 'Demo Luanda', 'Luanda', [
    ['ARM-VIA', 'Armazém Central Viana', 'CENTRAL_WAREHOUSE'],
    ['LJ-TAL', 'Loja Talatona', 'STORE'],
    ['LJ-KIL', 'Loja Kilamba', 'STORE'],
  ]);
  const benguela = await createBusinessUnit(org.id, 'BGL', 'Demo Benguela', 'Benguela', [
    ['ARM-BGL', 'Armazém Benguela', 'CENTRAL_WAREHOUSE'],
    ['LJ-LOB', 'Loja Lobito', 'STORE'],
  ]);

  const superAdmin = await upsertUser({ email: 'superadmin@demo.local', name: 'Ana Super Admin', role: 'SUPER_ADMIN', organizationId: org.id });
  const adminLuanda = await upsertUser({ email: 'admin.luanda@demo.local', name: 'Bruno Admin Luanda', role: 'BU_ADMIN', organizationId: org.id, businessUnitId: luanda.bu.id });
  const gestor = await upsertUser({
    email: 'gestor.luanda@demo.local',
    name: 'Carla Gestora de Stock',
    role: 'STOCK_MANAGER',
    organizationId: org.id,
    businessUnitId: luanda.bu.id,
    permissions: ['MANAGE_CATALOG', 'APPROVE_ADJUSTMENTS'],
  });
  await upsertUser({
    email: 'operador.talatona@demo.local',
    name: 'Daniel Operador',
    role: 'WAREHOUSE_OPERATOR',
    organizationId: org.id,
    businessUnitId: luanda.bu.id,
    stockPointIds: [luanda.points[1].id],
  });
  await upsertUser({ email: 'admin.benguela@demo.local', name: 'Eva Admin Benguela', role: 'BU_ADMIN', organizationId: org.id, businessUnitId: benguela.bu.id });
  await upsertUser({ email: 'consulta@demo.local', name: 'Filipe Consulta', role: 'VIEWER', organizationId: org.id, businessUnitId: luanda.bu.id });

  const products = await createCatalog(org.id, DEMO_CATALOG);
  await createStock(org.id, superAdmin.id, [...luanda.points, ...benguela.points], products);
  await createTransfersAndReceipts(org.id, {
    luanda,
    benguela,
    users: { superAdmin, adminLuanda, gestor },
    products,
  });
  console.log(`• Organização DEMO criada: ${products.length} produtos, 5 pontos de stock`);
}

async function seedSecondOrganization() {
  const org = await createOrganization('NORTE', 'Norte Distribuição');
  if (!org) return console.log('• Organização NORTE já existe — ignorada');
  const uige = await createBusinessUnit(org.id, 'UIG', 'Norte Uíge', 'Uíge', [['ARM-UIG', 'Armazém Uíge', 'CENTRAL_WAREHOUSE']]);
  const admin = await upsertUser({ email: 'superadmin@norte.local', name: 'Gil Super Admin Norte', role: 'SUPER_ADMIN', organizationId: org.id });
  const products = await createCatalog(org.id, [
    {
      name: 'Materiais de Construção',
      code: 'MAT',
      colors: ['#475569', '#1E293B'],
      products: [
        ['Cimento 50 kg', 'UN', 6500, 100, 600],
        ['Varão de Ferro 12 mm', 'UN', 4200, 80, 400],
      ],
    },
    {
      name: 'Ferramentas',
      code: 'FER',
      colors: ['#DC2626', '#7F1D1D'],
      products: [['Martelo 500 g', 'UN', 3800, 10, 60]],
    },
  ]);
  await createStock(org.id, admin.id, uige.points, products);
  console.log('• Organização NORTE criada (catálogo separado)');
}

/**
 * Bases criadas antes da Fase 2: acrescenta remessas, fornecedores e receções à Organização DEMO
 * (uma única vez) e remove a remessa de demonstração antiga, que não tinha movimentos de saída.
 */
async function upgradeDemoOrganization() {
  const org = await prisma.organization.findUniqueOrThrow({ where: { code: 'DEMO' } });
  if ((await prisma.supplier.count({ where: { organizationId: org.id } })) > 0) {
    return console.log('• Organização DEMO já existe — ignorada');
  }
  await prisma.transfer.deleteMany({ where: { organizationId: org.id, number: { startsWith: 'RM-' } } });
  const unit = async (code: string, pointCodes: string[]) => {
    const bu = await prisma.businessUnit.findFirstOrThrow({ where: { organizationId: org.id, code } });
    const points = await prisma.stockPoint.findMany({ where: { businessUnitId: bu.id } });
    return { bu, points: pointCodes.map((c) => points.find((p) => p.code === c)!) };
  };
  const user = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } });
  const products = await prisma.product.findMany({
    where: { organizationId: org.id },
    orderBy: [{ createdAt: 'asc' }, { sku: 'asc' }],
    select: { id: true, costPrice: true, tracksExpiry: true },
  });
  await createTransfersAndReceipts(org.id, {
    luanda: await unit('LDA', ['ARM-VIA', 'LJ-TAL', 'LJ-KIL']),
    benguela: await unit('BGL', ['ARM-BGL', 'LJ-LOB']),
    users: {
      superAdmin: await user('superadmin@demo.local'),
      adminLuanda: await user('admin.luanda@demo.local'),
      gestor: await user('gestor.luanda@demo.local'),
    },
    products: products.map((p) => ({ id: p.id, cost: Number(p.costPrice), expiry: p.tracksExpiry })),
  });
  console.log('• Organização DEMO atualizada: remessas, fornecedores e receções (Fase 2)');
}

async function main() {
  // Dados e palavras-passe de demonstração: nunca numa instalação de produção (usar db:bootstrap).
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Seed de demonstração recusado com NODE_ENV=production. Use "npm run db:bootstrap".');
  }
  await seedPlatformAdmin();
  await seedDemoOrganization();
  await seedSecondOrganization();
  console.log(`\nUtilizadores de demonstração (palavra-passe: ${process.env.SEED_PASSWORD ? '<SEED_PASSWORD>' : PASSWORD}):`);
  console.log('  admin@stockman.local          Administrador da Plataforma');
  console.log('  superadmin@demo.local         Super Admin de UN (Demo Market)');
  console.log('  admin.luanda@demo.local       Admin de UN (Demo Luanda)');
  console.log('  gestor.luanda@demo.local      Gestor de Stock (Demo Luanda)');
  console.log('  operador.talatona@demo.local  Operador (Loja Talatona)');
  console.log('  admin.benguela@demo.local     Admin de UN (Demo Benguela)');
  console.log('  consulta@demo.local           Consulta (Demo Luanda)');
  console.log('  superadmin@norte.local        Super Admin de UN (Norte Distribuição)');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
