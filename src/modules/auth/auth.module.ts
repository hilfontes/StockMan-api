import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { UsersModule } from '../users/users.module';
import { ACCESS_TOKEN_ISSUER, SESSION_READER, TOTP_PROVIDER } from './application/ports/session.ports';
import { SessionGuardService } from './application/session-guard.service';
import { SessionIssuer } from './application/session-issuer.service';
import { AccountAdminUseCases } from './application/use-cases/account-admin.use-cases';
import { ActivateAccountUseCase } from './application/use-cases/activate-account.use-case';
import { GetSessionUseCase } from './application/use-cases/get-session.use-case';
import { LoginUseCase } from './application/use-cases/login.use-case';
import { PasswordUseCases } from './application/use-cases/password.use-cases';
import { SessionUseCases } from './application/use-cases/session.use-cases';
import { TwoFactorUseCases } from './application/use-cases/two-factor.use-cases';
import { SECURITY_REPOSITORY } from './domain/security-repository.interface';
import { JwtAccessTokenIssuer } from './infrastructure/jwt-access-token.issuer';
import { OtplibTotpProvider } from './infrastructure/otplib-totp.provider';
import { PrismaSessionReader } from './infrastructure/prisma-session.reader';
import { SecurityPrismaRepository } from './infrastructure/security.prisma-repository';
import { SecurityMailer } from './infrastructure/security-mailer';
import { AuthController } from './presentation/auth.controller';
import { JwtStrategy } from './presentation/jwt.strategy';
import { PlatformSettingsController, SecurityAdminController, SessionsController } from './presentation/security-admin.controller';

@Module({
  imports: [
    UsersModule,
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: { expiresIn: config.get<string>('JWT_EXPIRES_IN', '8h') as never },
      }),
    }),
  ],
  controllers: [AuthController, SessionsController, SecurityAdminController, PlatformSettingsController],
  providers: [
    LoginUseCase,
    ActivateAccountUseCase,
    GetSessionUseCase,
    TwoFactorUseCases,
    PasswordUseCases,
    SessionUseCases,
    AccountAdminUseCases,
    SessionIssuer,
    SessionGuardService,
    SecurityMailer,
    JwtStrategy,
    { provide: SESSION_READER, useClass: PrismaSessionReader },
    { provide: ACCESS_TOKEN_ISSUER, useClass: JwtAccessTokenIssuer },
    { provide: SECURITY_REPOSITORY, useClass: SecurityPrismaRepository },
    { provide: TOTP_PROVIDER, useClass: OtplibTotpProvider },
  ],
  exports: [SESSION_READER],
})
export class AuthModule {}
