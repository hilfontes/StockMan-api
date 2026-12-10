import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_URLS, AppUrls, ORG_STRUCTURE_READER } from './application/ports/org-structure.port';
import { PrismaOrgStructureReader } from './infrastructure/access/prisma-org-structure.reader';
import { AUDIT_LOG } from './application/ports/audit-log.port';
import { STOCK_POINT_SCOPE } from './application/ports/stock-point-scope.port';
import { PrismaStockPointScopeAdapter } from './infrastructure/access/prisma-stock-point-scope.adapter';
import { PrismaAuditLogAdapter } from './infrastructure/audit/prisma-audit-log.adapter';
import { PrismaService } from './infrastructure/database/prisma.service';
import { PASSWORD_HASHER, TOKEN_GENERATOR } from './application/ports/security.port';
import { BcryptPasswordHasher, CryptoTokenGenerator } from './infrastructure/security/security.adapters';
import { MAILER } from './application/ports/mailer.port';
import { MailerService } from './infrastructure/mail/mailer.service';
import { SecretBox } from './infrastructure/security/secret-box';

@Global()
@Module({
  providers: [
    PrismaService,
    { provide: AUDIT_LOG, useClass: PrismaAuditLogAdapter },
    { provide: STOCK_POINT_SCOPE, useClass: PrismaStockPointScopeAdapter },
    { provide: PASSWORD_HASHER, useClass: BcryptPasswordHasher },
    { provide: TOKEN_GENERATOR, useClass: CryptoTokenGenerator },
    { provide: ORG_STRUCTURE_READER, useClass: PrismaOrgStructureReader },
    MailerService,
    { provide: MAILER, useExisting: MailerService },
    SecretBox,
    {
      provide: APP_URLS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): AppUrls => ({
        frontendUrl: config.getOrThrow<string>('FRONTEND_URL'),
      }),
    },
  ],
  exports: [
    PrismaService,
    AUDIT_LOG,
    STOCK_POINT_SCOPE,
    PASSWORD_HASHER,
    TOKEN_GENERATOR,
    ORG_STRUCTURE_READER,
    APP_URLS,
    MAILER,
    MailerService,
    SecretBox,
  ],
})
export class SharedModule {}
