import { Module } from "@nestjs/common";
import { PaymentsModule } from "../payments/payments.module.js";
import { FinanceModule } from "../finance/finance.module.js";
import { OrderAlertsModule } from "../order-alerts/order-alerts.module.js";
import { OrdersController } from "./orders.controller.js";
import { PaystackWebhookController } from "../payments/paystack-webhook.controller.js";
import { OrdersService } from "./orders.service.js";
import { DatabaseService } from "../database/database.service.js";
import { ConfigService } from "@nestjs/config";
import { OrderExpiryService } from "./order-expiry.service.js";
import { AdminOrdersService } from "./admin-orders.service.js";
import { AdminOrdersController } from "./admin-orders.controller.js";

@Module({
  imports: [PaymentsModule, FinanceModule, OrderAlertsModule],
  controllers: [OrdersController, PaystackWebhookController, AdminOrdersController],
  providers: [OrdersService, DatabaseService, ConfigService, AdminOrdersService, OrderExpiryService],
  exports: [OrdersService, AdminOrdersService],
})
export class OrdersModule {}