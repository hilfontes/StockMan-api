import { Organization } from '../domain/organization.entity';
import { OrganizationResponseDto } from './dtos/organization.dtos';

export const OrganizationMapper = {
  toResponse(org: Organization): OrganizationResponseDto {
    const s = org.snapshot();
    return {
      id: s.id,
      code: s.code,
      name: s.name,
      nif: s.nif,
      address: s.address,
      country: s.country,
      phone: s.phone,
      email: s.email,
      currency: s.currency,
      locale: s.locale,
      status: s.status,
      requireTwoFactor: s.requireTwoFactor,
      createdAt: s.createdAt,
    };
  },
};
