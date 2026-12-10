import { RecordStatus } from '@/shared/domain/auth-context';
import { InvalidDataError } from '@/shared/domain/errors/domain.error';
import { normalizeCode } from '@/shared/domain/value-objects/code';
import { OrganizationAlreadyInStatusError } from './organization.errors';

export interface OrganizationProps {
  id: string;
  code: string;
  name: string;
  nif: string | null;
  address: string | null;
  country: string | null;
  phone: string | null;
  email: string | null;
  currency: string;
  locale: string;
  status: RecordStatus;
  /** UC-A01 — 2FA obrigatório para todos os utilizadores da Organização */
  requireTwoFactor: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type OrganizationDetails = Pick<OrganizationProps, 'name' | 'nif' | 'address' | 'country' | 'phone' | 'email' | 'currency' | 'locale' | 'requireTwoFactor'>;

export class Organization {
  private constructor(private props: OrganizationProps) {}

  static create(input: { code: string } & Partial<OrganizationDetails> & { name: string }, id: string): Organization {
    const now = new Date();
    const org = new Organization({
      id,
      code: normalizeCode(input.code),
      name: '',
      nif: null,
      address: null,
      country: null,
      phone: null,
      email: null,
      currency: 'AOA',
      locale: 'pt',
      status: 'ACTIVE',
      requireTwoFactor: false,
      createdAt: now,
      updatedAt: now,
    });
    org.applyDetails(input);
    return org;
  }

  static restore(props: OrganizationProps): Organization {
    return new Organization({ ...props });
  }

  update(changes: Partial<OrganizationDetails>): void {
    this.applyDetails(changes);
    this.props.updatedAt = new Date();
  }

  private applyDetails(changes: Partial<OrganizationDetails>): void {
    if (changes.name !== undefined) {
      const name = changes.name.trim();
      if (name.length < 2) throw new InvalidDataError('O nome deve ter pelo menos 2 caracteres', 'INVALID_NAME');
      this.props.name = name;
    }
    for (const key of ['nif', 'address', 'country', 'phone', 'email'] as const) {
      if (changes[key] !== undefined) this.props[key] = changes[key]?.trim() || null;
    }
    if (changes.currency) this.props.currency = changes.currency.trim().toUpperCase();
    if (changes.locale) this.props.locale = changes.locale;
    if (changes.requireTwoFactor !== undefined) this.props.requireTwoFactor = changes.requireTwoFactor;
  }

  /** UC-S15 A2/A3 — a desativação bloqueia o acesso sem apagar dados. */
  changeStatus(status: RecordStatus): void {
    if (this.props.status === status) throw new OrganizationAlreadyInStatusError(status);
    this.props.status = status;
    this.props.updatedAt = new Date();
  }

  get id() { return this.props.id; }
  get code() { return this.props.code; }
  get name() { return this.props.name; }
  get status() { return this.props.status; }
  snapshot(): OrganizationProps { return { ...this.props }; }
}
