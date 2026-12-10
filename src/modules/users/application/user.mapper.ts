import { User } from '../domain/user.entity';
import { UserResponseDto } from './dtos/user.dtos';

export const UserMapper = {
  toResponse(user: User, activationUrl?: string): UserResponseDto {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      organizationId: user.organizationId,
      businessUnitId: user.businessUnitId,
      allStockPoints: user.allStockPoints,
      stockPointIds: user.stockPointIds,
      permissions: user.permissions,
      locale: user.locale,
      theme: user.theme,
      lastLoginAt: user.lastLoginAt,
      extendedSessionTimeout: user.extendedSessionTimeout,
      lockedAt: user.lockedAt,
      lockedReason: user.lockedReason,
      twoFactorEnabled: user.twoFactorEnabled,
      createdAt: user.createdAt,
      ...(activationUrl ? { activationUrl } : {}),
    };
  },

  activationUrl(frontendUrl: string, token: string): string {
    return `${frontendUrl.replace(/\/$/, '')}/ativar?token=${encodeURIComponent(token)}`;
  },
};
