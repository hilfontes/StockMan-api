import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AccessTokenPayload, IAccessTokenIssuer } from '../application/ports/session.ports';

const MFA_PURPOSE = 'mfa';
const MFA_TTL_SECONDS = 5 * 60;

@Injectable()
export class JwtAccessTokenIssuer implements IAccessTokenIssuer {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async issue(payload: AccessTokenPayload): Promise<{ accessToken: string; expiresIn: string; expiresAt: Date }> {
    const expiresIn = this.config.get<string>('JWT_EXPIRES_IN', '8h');
    const accessToken = await this.jwt.signAsync({ sub: payload.sub, org: payload.org, role: payload.role, sid: payload.sid });
    const decoded = this.jwt.decode<{ exp?: number }>(accessToken);
    const expiresAt = new Date((decoded?.exp ?? Math.floor(Date.now() / 1000) + 8 * 3600) * 1000);
    return { accessToken, expiresIn, expiresAt };
  }

  async issueMfaChallenge(userId: string): Promise<{ challengeToken: string; expiresInSeconds: number }> {
    const challengeToken = await this.jwt.signAsync({ sub: userId, purpose: MFA_PURPOSE }, { expiresIn: MFA_TTL_SECONDS });
    return { challengeToken, expiresInSeconds: MFA_TTL_SECONDS };
  }

  async verifyMfaChallenge(token: string): Promise<string | null> {
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: string; purpose?: string }>(token);
      return payload.purpose === MFA_PURPOSE && payload.sub ? payload.sub : null;
    } catch {
      return null;
    }
  }
}
