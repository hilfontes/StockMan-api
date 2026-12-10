import { Module } from '@nestjs/common';
import { ChangeUserStatusUseCase } from './application/use-cases/change-user-status.use-case';
import { CreateUserUseCase } from './application/use-cases/create-user.use-case';
import { GetUserUseCase } from './application/use-cases/get-user.use-case';
import { ListUsersUseCase } from './application/use-cases/list-users.use-case';
import { ResendInvitationUseCase } from './application/use-cases/resend-invitation.use-case';
import { UpdateMyPreferencesUseCase } from './application/use-cases/update-my-preferences.use-case';
import { UpdateUserUseCase } from './application/use-cases/update-user.use-case';
import { UserScopeValidator } from './application/user-scope.validator';
import { USER_REPOSITORY } from './domain/user-repository.interface';
import { InvitationMailer } from './infrastructure/invitation-mailer';
import { UserPrismaRepository } from './infrastructure/user.prisma-repository';
import { UsersController } from './presentation/users.controller';

@Module({
  controllers: [UsersController],
  providers: [
    UserScopeValidator,
    CreateUserUseCase,
    UpdateUserUseCase,
    ChangeUserStatusUseCase,
    ResendInvitationUseCase,
    ListUsersUseCase,
    GetUserUseCase,
    UpdateMyPreferencesUseCase,
    InvitationMailer,
    { provide: USER_REPOSITORY, useClass: UserPrismaRepository },
  ],
  exports: [USER_REPOSITORY, InvitationMailer],
})
export class UsersModule {}
