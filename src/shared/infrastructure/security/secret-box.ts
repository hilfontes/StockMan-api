import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Cifra simétrica (AES-256-GCM) de segredos guardados na base de dados, como o segredo TOTP
 * do 2FA. Chave: SECRETS_ENCRYPTION_KEY (64 caracteres hex) ou, na sua falta, derivada do
 * JWT_SECRET. Formato: v1:<iv b64>:<tag b64>:<dados b64>.
 */
@Injectable()
export class SecretBox {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const explicit = config.get<string>('SECRETS_ENCRYPTION_KEY');
    this.key = explicit
      ? Buffer.from(explicit, 'hex')
      : createHash('sha256').update(`${config.getOrThrow<string>('JWT_SECRET')}:stockman-secrets`).digest();
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
  }

  decrypt(sealed: string): string {
    const [version, iv, tag, data] = sealed.split(':');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Segredo cifrado inválido');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }
}
