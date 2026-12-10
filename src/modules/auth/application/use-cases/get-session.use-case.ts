import { Inject, Injectable } from '@nestjs/common';
import { AuthContext } from '@/shared/domain/auth-context';
import { ISessionReader, SESSION_READER, SessionContext } from '../ports/session.ports';

/** Dados da sessão: utilizador, Organização e UN/pontos acessíveis (seletor de contexto). */
@Injectable()
export class GetSessionUseCase {
  constructor(@Inject(SESSION_READER) private readonly sessions: ISessionReader) {}

  execute(actor: AuthContext): Promise<SessionContext> {
    return this.sessions.loadSessionContext(actor);
  }
}
