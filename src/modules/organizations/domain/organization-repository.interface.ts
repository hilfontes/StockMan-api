import { RecordStatus } from '@/shared/domain/auth-context';
import { User } from '@/modules/users/domain/user.entity';
import { Organization } from './organization.entity';

export const ORGANIZATION_REPOSITORY = Symbol('IOrganizationRepository');

export interface OrganizationListRow {
  id: string;
  code: string;
  name: string;
  nif: string | null;
  status: RecordStatus;
  requireTwoFactor: boolean;
  createdAt: Date;
  businessUnitCount: number;
  stockPointCount: number;
  userCount: number;
  superAdmins: { id: string; name: string; email: string; status: string; lockedAt: Date | null }[];
}

export interface IOrganizationRepository {
  findById(id: string): Promise<Organization | null>;
  list(filter: { search?: string; status?: RecordStatus; page: number; pageSize: number }): Promise<{ items: OrganizationListRow[]; total: number }>;
  save(organization: Organization): Promise<void>;
  /**
   * Transação única (UC-S15 passo 6): cria a Organização, o primeiro Super Admin de UN e,
   * opcionalmente, o modelo base (unidades de medida).
   */
  createWithFounder(organization: Organization, founder: User, seedDefaults: boolean): Promise<void>;
}
