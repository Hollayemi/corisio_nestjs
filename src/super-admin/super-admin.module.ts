import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { NotificationModule } from "../notification/notification.module.js";
import { PaymentsModule } from "../payments/payments.module.js";
import { FinanceModule } from "../finance/finance.module.js";
import { VerificationModule } from "../verification/verification.module.js";
import { SAPayoutsController } from "./payouts/payouts.controller.js";
import { SAPayoutsService } from "./payouts/payouts.service.js";
import { SADispatchController, SADispatchService } from "./dispatch/dispatch.js";
import { SARefundsController, SARefundsService } from "./refunds/refunds.js";
import { AuditService } from "./audit/audit.service.js";
import { SANotifier } from "./common/notifier.service.js";
import { PermissionsGuard } from "./guards/permissions.guard.js";
import { SAActivityController } from "./activity/activity.controller.js";
import { SAActivityService } from "./activity/activity.service.js";
import { SACategoriesController } from "./categories/categories.controller.js";
import { SACategoriesService } from "./categories/categories.service.js";
import { SAOrdersController } from "./orders/orders.controller.js";
import { SAOrdersService } from "./orders/orders.service.js";
import { SAOverviewController } from "./overview/overview.controller.js";
import { SAOverviewService } from "./overview/overview.service.js";
import { SAPaymentsController } from "./payments/payments.controller.js";
import { SAPaymentsService } from "./payments/payments.service.js";
import { SAProductsController } from "./products/products.controller.js";
import { SAProductsService } from "./products/products.service.js";
import { SASettingsController } from "./settings/settings.controller.js";
import { SASettingsService } from "./settings/settings.service.js";
import { SAStoreOwnersController } from "./store-owners/store-owners.controller.js";
import { SAStoreOwnersService } from "./store-owners/store-owners.service.js";
import { SAStoresController } from "./stores/stores.controller.js";
import { SAStoresService } from "./stores/stores.service.js";
import { SAUsersController } from "./users/users.controller.js";
import { SAUsersService } from "./users/users.service.js";

/**
 * Platform admin API, mounted at /api/super-admin/*.
 * Every controller is guarded by JwtAuthGuard + PermissionsGuard and every
 * handler declares the permission it needs (deny by default).
 */
@Module({
  imports: [DatabaseModule, NotificationModule, PaymentsModule, FinanceModule, VerificationModule],
  controllers: [
    SAOverviewController,
    SAUsersController,
    SAStoreOwnersController,
    SAStoresController,
    SAProductsController,
    SACategoriesController,
    SAOrdersController,
    SAPaymentsController,
    SAPayoutsController,
    SARefundsController,
    SADispatchController,
    SASettingsController,
    SAActivityController,
  ],
  providers: [
    PermissionsGuard,
    AuditService,
    SANotifier,
    SAOverviewService,
    SAUsersService,
    SAStoreOwnersService,
    SAStoresService,
    SAProductsService,
    SACategoriesService,
    SAOrdersService,
    SAPaymentsService,
    SAPayoutsService,
    SARefundsService,
    SADispatchService,
    SASettingsService,
    SAActivityService,
  ],
})
export class SuperAdminModule {}
