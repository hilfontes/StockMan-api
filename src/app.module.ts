import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { envValidationSchema } from './config/env.validation';
import { AdjustmentsModule } from './modules/adjustments/adjustments.module';
import { SalesModule } from './modules/sales/sales.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ReportsModule } from './modules/reports/reports.module';
import { BusinessUnitsModule } from './modules/business-units/business-units.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { StockPointsModule } from './modules/stock-points/stock-points.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { ExpiryModule } from './modules/expiry/expiry.module';
import { InventoriesModule } from './modules/inventories/inventories.module';
import { ReplenishmentModule } from './modules/replenishment/replenishment.module';
import { RequisitionsModule } from './modules/requisitions/requisitions.module';
import { ReturnsModule } from './modules/returns/returns.module';
import { StockModule } from './modules/stock/stock.module';
import { SupplierReceiptsModule } from './modules/supplier-receipts/supplier-receipts.module';
import { SuppliersModule } from './modules/suppliers/suppliers.module';
import { TransfersModule } from './modules/transfers/transfers.module';
import { UsersModule } from './modules/users/users.module';
import { JwtAuthGuard } from './shared/presentation/guards/jwt-auth.guard';
import { RolesGuard } from './shared/presentation/guards/roles.guard';
import { SharedModule } from './shared/shared.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envValidationSchema }),
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
    ScheduleModule.forRoot(),
    SharedModule,
    AuthModule,
    UsersModule,
    OrganizationsModule,
    BusinessUnitsModule,
    StockPointsModule,
    CatalogModule,
    StockModule,
    SuppliersModule,
    TransfersModule,
    SupplierReceiptsModule,
    // Fase 3
    InventoriesModule,
    AdjustmentsModule,
    SalesModule,
    ExpiryModule,
    ReplenishmentModule,
    RequisitionsModule,
    ReturnsModule,
    // Fase 4
    AuditModule,
    NotificationsModule,
    ReportsModule,
  ],
  providers: [
    // Ordem: limite de pedidos → autenticação → perfis
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
