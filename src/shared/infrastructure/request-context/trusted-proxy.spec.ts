import express from 'express';
import type { AddressInfo } from 'node:net';
import { trustedProxyMiddleware } from './trusted-proxy';

const SECRET = 'segredo-partilhado-com-pelo-menos-32-caracteres';

/** Simula a produção: nginx no loopback (acrescenta o IP da ligação ao X-Forwarded-For) e TRUST_PROXY=2. */
async function ipSeen(secret: string | undefined, headers: Record<string, string>): Promise<{ ip: string; key: unknown }> {
  const app = express();
  app.set('trust proxy', 2);
  app.use(trustedProxyMiddleware(secret));
  app.get('/', (req, res) => res.json({ ip: req.ip, key: req.headers['x-stockman-proxy-key'] ?? null }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/`, { headers });
    return (await res.json()) as { ip: string; key: unknown };
  } finally {
    server.close();
  }
}

describe('trustedProxyMiddleware', () => {
  it('aceita o IP do browser quando o pedido traz o segredo (servidor Next.js)', async () => {
    const r = await ipSeen(SECRET, { 'x-forwarded-for': '102.1.2.3, 76.76.21.9', 'x-stockman-proxy-key': SECRET });
    expect(r).toEqual({ ip: '102.1.2.3', key: null });
  });

  it('ignora um X-Forwarded-For falso sem o segredo e usa o IP real da ligação', async () => {
    const forged = await ipSeen(SECRET, { 'x-forwarded-for': '1.1.1.1, 203.0.113.7' });
    expect(forged.ip).toBe('203.0.113.7');
    const wrongKey = await ipSeen(SECRET, { 'x-forwarded-for': '1.1.1.1, 203.0.113.7', 'x-stockman-proxy-key': 'x'.repeat(SECRET.length) });
    expect(wrongKey).toEqual({ ip: '203.0.113.7', key: null });
  });

  it('sem PROXY_SHARED_SECRET (desenvolvimento) não altera nada', async () => {
    const r = await ipSeen(undefined, { 'x-forwarded-for': '102.1.2.3, 76.76.21.9' });
    expect(r.ip).toBe('102.1.2.3');
  });
});
