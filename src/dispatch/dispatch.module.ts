import { Module } from "@nestjs/common";
import { DatabaseService } from "../database/database.service.js";
import { NotificationModule } from "../notification/notification.module.js";
import { DispatchFinanceController, DispatchFinanceService } from "./dispatch-finance.js";
import { FinanceModule } from "../finance/finance.module.js";
import { DeskController, RiderController } from "./dispatch.controller.js";
import { DispatchService } from "./dispatch.service.js";

@Module({
  imports: [FinanceModule, NotificationModule],
  // RiderController first, so /dispatch/rider/... is never read as a desk route.
  controllers: [RiderController, DeskController, DispatchFinanceController],
  providers: [DispatchService, DispatchFinanceService, DatabaseService],
})
export class DispatchModule {}
