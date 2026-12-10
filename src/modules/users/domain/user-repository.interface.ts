import { Role } from '@/shared/domain/auth-context';
import { User, UserStatus } from './user.entity';

export const USER_REPOSITORY = Symbol('IUserRepository');

export interface UserListFilter {
  organizationId: string;
  businessUnitId?: string;
  role?: Role;
  status?: UserStatus;
  search?: string;
  page: number;
  pageSize: number;
}

export interface UserListRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: UserStatus;
  businessUnitId: string | null;
  businessUnitName: string | null;
  allStockPoints: boolean;
  stockPointCount: number;
  lastLoginAt: Date | null;
  /** UC-A04 — conta bloqueada por tentativas falhadas */
  locked: boolean;
  twoFactorEnabled: boolean;
}

export interface IUserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  findByActivationTokenHash(hash: string): Promise<User | null>;
  emailExists(email: string): Promise<boolean>;
  countActiveSuperAdmins(organizationId: string): Promise<number>;
  list(filter: UserListFilter): Promise<{ items: UserListRow[]; total: number }>;
  save(user: User): Promise<void>;
  endActiveSessions(userId: string, endedById: string): Promise<number>;
}
