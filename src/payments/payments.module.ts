import { Module } from "@nestjs/common";
import { PaystackService } from "./paystack.service.js";
import { SettlementService } from "./settlement.service.js";
import { PaymentsController } from "./payments.controller.js";
import { ConfigService } from "@nestjs/config";
import { DatabaseService } from "../database/database.service.js";
import { OrderAlertsModule } from "../order-alerts/order-alerts.module.js";

@Module({
   imports: [OrderAlertsModule],
  controllers: [PaymentsController],
  providers: [PaystackService, SettlementService, ConfigService, DatabaseService],
  exports: [PaystackService, SettlementService],
})
export class PaymentsModule {}