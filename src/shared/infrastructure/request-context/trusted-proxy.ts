import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const PROXY_KEY_HEADER = 'x-stockman-proxy-key';

/**
 * Em produção a API é pública (o frontend corre na Vercel), por isso qualquer pessoa pode enviar
 * um X-Forwarded-For falso. Com PROXY_SHARED_SECRET definido, o IP reenviado só é aceite quando o
 * pedido traz o segredo, que só o servidor Next.js conhece. Sem o segredo, fica apenas a última
 * entrada, a que o nginx acrescentou com o IP real da ligação. Sem PROXY_SHARED_SECRET
 * (desenvolvimento) nada muda.
 *
 * Em produção usa-se TRUST_PROXY=2 (nginx + servidor Next.js):
 *   - com o segredo:  X-Forwarded-For "browser, ip-vercel" → req.ip = browser
 *   - sem o segredo:  X-Forwarded-For "ip-real"            → req.ip = ip-real
 */
export function trustedProxyMiddleware(secret: string | undefined) {
  const expected = secret ? Buffer.from(secret) : null;
  return (req: Request, _res: Response, next: NextFunction): void => {
    const provided = req.headers[PROXY_KEY_HEADER];
    delete req.headers[PROXY_KEY_HEADER];
    if (!expected) return next();

    const value = Buffer.from(typeof provided === 'string' ? provided : '');
    const trusted = value.length === expected.length && timingSafeEqual(value, expected);
    if (!trusted) {
      const chain = String(req.headers['x-forwarded-for'] ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      const last = chain.at(-1);
      if (last) req.headers['x-forwarded-for'] = last;
      else delete req.headers['x-forwarded-for'];
    }
    next();
  };
}
