import { Category } from './category.entity';
import { Product, normalizeSku } from './product.entity';

const ORG = '11111111-1111-1111-1111-111111111111';

describe('Category (UC-S04)', () => {
  const top = () => Category.create({ organizationId: ORG, name: 'Bebidas', sortOrder: 0, imageKey: 'k', parent: null }, 'c1');

  it('exige imagem no 1.º nível', () => {
    expect(() => Category.create({ organizationId: ORG, name: 'Bebidas', sortOrder: 0, imageKey: null, parent: null }, 'c1')).toThrow(
      'imagem é obrigatória',
    );
  });

  it('subcategoria não precisa de imagem', () => {
    const child = Category.create({ organizationId: ORG, name: 'Águas', sortOrder: 0, imageKey: null, parent: top() }, 'c2');
    expect(child.parentId).toBe('c1');
  });

  it('máximo de 2 níveis', () => {
    const child = Category.create({ organizationId: ORG, name: 'Águas', sortOrder: 0, imageKey: null, parent: top() }, 'c2');
    expect(() => Category.create({ organizationId: ORG, name: 'Com gás', sortOrder: 0, imageKey: null, parent: child }, 'c3')).toThrow(
      'máximo 2 níveis',
    );
  });

  it('não desativa com produtos ativos sem destino', () => {
    expect(() => top().deactivate({ activeProducts: 3, activeChildren: 0, productsMoved: false })).toThrow('produto(s) ativo(s)');
  });

  it('não desativa com subcategorias ativas', () => {
    expect(() => top().deactivate({ activeProducts: 0, activeChildren: 1, productsMoved: false })).toThrow('subcategorias');
  });
});

describe('Product (UC-S05)', () => {
  const create = () =>
    Product.create(
      { organizationId: ORG, sku: 'beb-0001', name: 'Água 1,5 L', categoryId: 'c1', unitOfMeasureId: 'u1', costPrice: 100 },
      'p1',
    );

  it('normaliza o SKU em maiúsculas', () => expect(create().sku).toBe('BEB-0001'));
  it('rejeita SKU inválido', () => expect(() => normalizeSku('com espaço')).toThrow('SKU inválido'));
  it('custo inicial não gera histórico', () => expect(create().takeCostChange()).toBeNull());

  it('alteração de custo gera histórico', () => {
    const p = create();
    p.update({ costPrice: 120 });
    expect(p.takeCostChange()).toEqual({ oldCost: 100, newCost: 120 });
    expect(p.takeCostChange()).toBeNull();
  });

  it('máximo tem de ser superior ao mínimo', () => {
    expect(() => create().update({ defaultMinStock: 50, defaultMaxStock: 40 })).toThrow('máximo');
  });

  it('códigos de barras repetidos são rejeitados', () => {
    expect(() => create().update({ barcodes: ['5601', '5601'] })).toThrow('repetidos');
  });

  it('SKU bloqueado após movimentos', () => {
    const p = Product.restore({ ...create().snapshot(), hasMovements: true });
    expect(() => p.update({ sku: 'OUTRO' })).toThrow('já tem movimentos');
  });
});
