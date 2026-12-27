import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { NotificationModule } from "../notification/notification.module.js";
import { PaymentsModule } from "../payments/payments.module.js";
import { BankService } from "./bank.service.js";
import { LedgerService } from "./ledger.service.js";
import { PayoutsController } from "./payouts.controller.js";
import { PayoutsService } from "./payouts.service.js";
import { OrderAlertsModule } from "../order-alerts/order-alerts.module.js";

/** Money: the ledger, store earnings, bank accounts and withdrawals. */
@Module({
  imports: [OrderAlertsModule, DatabaseModule, NotificationModule, PaymentsModule],
  controllers: [PayoutsController],
  providers: [LedgerService, BankService, PayoutsService],
  exports: [LedgerService, BankService],
})
export class FinanceModule {}
