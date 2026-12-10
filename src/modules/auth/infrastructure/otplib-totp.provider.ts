import { Injectable } from '@nestjs/common';
import { authenticator } from 'otplib';
import { ITotpProvider } from '../application/ports/session.ports';

const ISSUER = 'StockMan';

/** TOTP de 6 dígitos a cada 30 s (Google/Microsoft Authenticator, Authy…). */
@Injectable()
export class OtplibTotpProvider implements ITotpProvider {
  private readonly totp = authenticator.clone({ window: 1, step: 30, digits: 6 });

  generateSecret(): string {
    return this.totp.generateSecret(20);
  }

  otpauthUrl(accountName: string, secret: string): string {
    return this.totp.keyuri(accountName, ISSUER, secret);
  }

  verify(code: string, secret: string): boolean {
    const token = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(token)) return false;
    try {
      return this.totp.check(token, secret);
    } catch {
      return false;
    }
  }
}
