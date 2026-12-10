import { Global, Module } from '@nestjs/common';
import { NOTIFIER } from '@/shared/application/ports/notifier.port';
import { NotificationJobsService } from './application/notification-jobs.service';
import { NotificationService } from './application/notification.service';
import { EmailOutboxUseCases, NotificationUseCases } from './application/notification.use-cases';
import { StockOutListener } from './application/stock-out.listener';
import { NOTIFICATION_REPOSITORY } from './domain/notification-repository.interface';
import { NotificationPrismaRepository } from './infrastructure/notification.prisma-repository';
import { NotificationsController, PlatformEmailsController } from './presentation/notifications.controller';

/**
 * Fase 4 — notificações no sistema (sino) e por email, resumos agendados e fila de emails.
 * Global: os módulos de negócio injetam NOTIFIER sem importar este módulo.
 */
@Global()
@Module({
  controllers: [NotificationsController, PlatformEmailsController],
  providers: [
    { provide: NOTIFICATION_REPOSITORY, useClass: NotificationPrismaRepository },
    NotificationService,
    { provide: NOTIFIER, useExisting: NotificationService },
    NotificationUseCases,
    EmailOutboxUseCases,
    NotificationJobsService,
    StockOutListener,
  ],
  exports: [NOTIFIER],
})
export class NotificationsModule {}
