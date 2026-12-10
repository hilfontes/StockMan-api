import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AuthContext } from '@/shared/domain/auth-context';

/** Injeta o AuthContext do utilizador autenticado. */
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const request = ctx.switchToHttp().getRequest<{ user: AuthContext }>();
  return request.user;
});
