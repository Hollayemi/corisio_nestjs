import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppThrottlerGuard } from './common/guards/app-throttler.guard.js';
import { validateEnv } from './common/config/env.validation.js';
import { HealthController } from './health.controller.js';
import { PickersModule } from './pickers/pickers.module.js';
import { MapsModule } from './maps/maps.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { ProductsModule } from './products/products.module.js';
import { CloudinaryModule } from './cloudinary/cloudinary.module.js';
import { CloudinaryController } from './cloudinary/cloudinary.controller.js';
import { UsersModule } from './users/users.module.js';
import { CartModule } from './cart/cart.module.js';
import { PromotionsModule } from './promotions/promotion.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { OverviewModule } from './overview/overview.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { EmailModule } from './notification/email/email.module.js';
import { NotificationModule } from './notification/notification.module.js';
import { StoresModule } from './stores/stores.module.js';
import { SuperAdminModule } from './super-admin/super-admin.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { DispatchModule } from './dispatch/dispatch.module.js';
import { VerificationModule } from './verification/verification.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ envFilePath: '.env', isGlobal: true, validate: validateEnv }),
    // Default limit per visitor. Credential routes set a stricter one with @Throttle.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
    DatabaseModule,
    EmailModule,
    AuthModule,
    CategoriesModule,
    ProductsModule,
    CloudinaryModule,
    UsersModule,
    CartModule,
    PromotionsModule,
    OrdersModule,
    PaymentsModule,
    OverviewModule,
    SettingsModule,
    NotificationModule,
    StoresModule,
    SuperAdminModule,
    FinanceModule,
    VerificationModule,
    DispatchModule,
    PickersModule,
    MapsModule,
  ],
  controllers: [AppController, CloudinaryController, HealthController],
  providers: [AppService, { provide: APP_GUARD, useClass: AppThrottlerGuard }],
})
export class AppModule {}
