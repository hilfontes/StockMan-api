import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthContext, Role } from '@/shared/domain/auth-context';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ROLES_KEY } from '../decorators/roles.decorator';

/**
 * Por omissão (sem @Roles) bloqueia o Administrador da Plataforma, que só acede às rotas
 * marcadas explicitamente com @Roles('PLATFORM_ADMIN') — isolamento de dados (UC-S15).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const user = context.switchToHttp().getRequest<{ user?: AuthContext }>().user;
    if (!user) return false;

    const required = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);
    if (!required || required.length === 0) {
      if (user.role === 'PLATFORM_ADMIN') {
        throw new ForbiddenException('O Administrador da Plataforma não tem acesso a dados das Organizações');
      }
      return true;
    }
    if (!required.includes(user.role)) throw new ForbiddenException('Não tem permissão para esta operação');
    return true;
  }
}
