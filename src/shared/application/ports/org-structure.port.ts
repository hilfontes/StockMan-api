export const ORG_STRUCTURE_READER = Symbol('IOrgStructureReader');
export const APP_URLS = Symbol('AppUrls');

export interface AppUrls {
  frontendUrl: string;
}

export interface BusinessUnitRef {
  id: string;
  organizationId: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE';
}

export interface StockPointRef {
  id: string;
  organizationId: string;
  businessUnitId: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE';
}

/** Leitura da estrutura organizacional usada por vários módulos para validar referências. */
export interface IOrgStructureReader {
  findBusinessUnit(organizationId: string, id: string): Promise<BusinessUnitRef | null>;
  findStockPoints(organizationId: string, ids: string[]): Promise<StockPointRef[]>;
}
