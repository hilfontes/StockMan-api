import { SetMetadata } from '@nestjs/common';
import { Role } from '@/shared/domain/auth-context';

export const ROLES_KEY = 'roles';
/** Perfis autorizados a nível de rota. Regras finas (UN, Organização) ficam nos Use Cases. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
