import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthContext } from '@/shared/domain/auth-context';
import { RequestContext } from '@/shared/infrastructure/request-context/request-context';
import { AccessTokenPayload, ISessionReader, SESSION_READER } from '../application/ports/session.ports';
import { SessionGuardService } from '../application/session-guard.service';

/**
 * O AuthContext é recarregado da base de dados em cada pedido: utilizadores ou Organizações
 * desativados perdem o acesso imediatamente e alterações de pontos têm efeito no pedido seguinte.
 * A sessão do servidor (`sid`) é validada em cada pedido (UC-A03): terminada, expirada ou
 * inativa → 401 com o motivo (SESSION_ENDED).
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    @Inject(SESSION_READER) private readonly sessions: ISessionReader,
    private readonly sessionGuard: SessionGuardService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthContext> {
    if (!payload?.sub) throw new UnauthorizedException();
    await this.sessionGuard.validate(payload);
    const context = await this.sessions.loadAuthContext(payload.sub);
    if (!context || context.organizationId !== payload.org) throw new UnauthorizedException();
    context.sessionId = payload.sid;
    RequestContext.setActor({
      userId: context.userId,
      userEmail: context.email,
      organizationId: context.organizationId,
      sessionId: payload.sid,
    });
    return context;
  }
}
