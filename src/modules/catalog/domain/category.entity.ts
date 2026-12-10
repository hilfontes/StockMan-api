import { RecordStatus } from '@/shared/domain/auth-context';
import { BusinessRuleViolationError } from '@/shared/domain/errors/domain.error';
import { optionalText, requiredText } from '@/shared/domain/value-objects/code';

export interface CategoryProps {
  id: string;
  organizationId: string;
  parentId: string | null;
  name: string;
  code: string | null;
  description: string | null;
  imageKey: string | null;
  sortOrder: number;
  status: RecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

export class CategoryImageRequiredError extends BusinessRuleViolationError {
  constructor() {
    super('A imagem é obrigatória para categorias de 1.º nível', 'CATEGORY_IMAGE_REQUIRED');
  }
}

export class CategoryDepthExceededError extends BusinessRuleViolationError {
  constructor() {
    super('São permitidos no máximo 2 níveis (Categoria > Subcategoria)', 'CATEGORY_DEPTH_EXCEEDED');
  }
}

/** UC-S04 — a categoria é a única entidade do catálogo com imagem. */
export class Category {
  private constructor(private props: CategoryProps) {}

  static create(
    input: {
      organizationId: string;
      name: string;
      code?: string | null;
      description?: string | null;
      sortOrder: number;
      imageKey: string | null;
      parent: Category | null;
    },
    id: string,
  ): Category {
    if (input.parent?.parentId) throw new CategoryDepthExceededError();
    if (!input.parent && !input.imageKey) throw new CategoryImageRequiredError();
    const now = new Date();
    return new Category({
      id,
      organizationId: input.organizationId,
      parentId: input.parent?.id ?? null,
      name: requiredText(input.name, 'O nome'),
      code: optionalText(input.code)?.toUpperCase() ?? null,
      description: optionalText(input.description),
      imageKey: input.imageKey,
      sortOrder: input.sortOrder,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    });
  }

  static restore(props: CategoryProps): Category {
    return new Category({ ...props });
  }

  update(changes: { name?: string; code?: string | null; description?: string | null; sortOrder?: number }): void {
    if (changes.name !== undefined) this.props.name = requiredText(changes.name, 'O nome');
    if (changes.code !== undefined) this.props.code = optionalText(changes.code)?.toUpperCase() ?? null;
    if (changes.description !== undefined) this.props.description = optionalText(changes.description);
    if (changes.sortOrder !== undefined) this.props.sortOrder = changes.sortOrder;
    this.props.updatedAt = new Date();
  }

  /** Muda a categoria-mãe respeitando o limite de 2 níveis. */
  moveTo(parent: Category | null, hasChildren: boolean): void {
    if (parent) {
      if (parent.id === this.id || parent.parentId) throw new CategoryDepthExceededError();
      if (hasChildren) throw new CategoryDepthExceededError();
    } else if (!this.props.imageKey) {
      throw new CategoryImageRequiredError();
    }
    this.props.parentId = parent?.id ?? null;
    this.props.updatedAt = new Date();
  }

  replaceImage(imageKey: string): string | null {
    const previous = this.props.imageKey;
    this.props.imageKey = imageKey;
    this.props.updatedAt = new Date();
    return previous;
  }

  /** UC-S04 A3 — não deixa produtos ativos nem subcategorias ativas sem categoria ativa. */
  deactivate(check: { activeProducts: number; activeChildren: number; productsMoved: boolean }): void {
    if (check.activeChildren > 0) {
      throw new BusinessRuleViolationError('Desative ou mova primeiro as subcategorias ativas', 'CATEGORY_HAS_ACTIVE_CHILDREN');
    }
    if (check.activeProducts > 0 && !check.productsMoved) {
      throw new BusinessRuleViolationError(
        `A categoria tem ${check.activeProducts} produto(s) ativo(s). Indique a categoria para onde os mover.`,
        'CATEGORY_HAS_ACTIVE_PRODUCTS',
      );
    }
    this.props.status = 'INACTIVE';
    this.props.updatedAt = new Date();
  }

  activate(): void {
    this.props.status = 'ACTIVE';
    this.props.updatedAt = new Date();
  }

  get id() { return this.props.id; }
  get organizationId() { return this.props.organizationId; }
  get parentId() { return this.props.parentId; }
  get name() { return this.props.name; }
  get code() { return this.props.code; }
  get imageKey() { return this.props.imageKey; }
  get status() { return this.props.status; }
  snapshot(): CategoryProps { return { ...this.props }; }
}
