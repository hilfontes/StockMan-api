import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

/**
 * Contexto do pedido HTTP em curso (IP, User-Agent, utilizador e sessão), disponível em
 * qualquer ponto da execução sem o passar explicitamente — usado pela auditoria (UC-A05)
 * e pelo registo de sessões (UC-A03). Fora de um pedido (tarefas agendadas) não existe.
 */
export interface RequestContextStore {
  ip: string | null;
  userAgent: string | null;
  userId?: string;
  userEmail?: string;
  organizationId?: string | null;
  sessionId?: string;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

export const RequestContext = {
  current(): RequestContextStore | undefined {
    return storage.getStore();
  },
  /** Executa fn com um contexto próprio (tarefas agendadas, testes). */
  run<T>(store: RequestContextStore, fn: () => T): T {
    return storage.run(store, fn);
  },
  /** Preenchido pela estratégia JWT depois de validar o token. */
  setActor(actor: { userId: string; userEmail: string; organizationId: string | null; sessionId?: string }): void {
    const store = storage.getStore();
    if (store) Object.assign(store, actor);
  },
};

/**
 * Middleware Express. Com `trust proxy` configurado (TRUST_PROXY), req.ip já é o IP do
 * browser reenviado pelo frontend em X-Forwarded-For; o User-Agent é reenviado tal como está.
 */
export function requestContextMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const ip = normalizeIp(req.ip ?? req.socket.remoteAddress ?? null);
  const userAgent = (req.headers['user-agent'] ?? '').slice(0, 500) || null;
  storage.run({ ip, userAgent }, () => next());
}

function normalizeIp(ip: string | null): string | null {
  if (!ip) return null;
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}
