import { Module } from "@nestjs/common";
import { DatabaseService } from "../database/database.service.js";
import { FinanceModule } from "../finance/finance.module.js";
import { DeskController, RiderController } from "./dispatch.controller.js";
import { DispatchService } from "./dispatch.service.js";

@Module({
  imports: [FinanceModule],
  // RiderController first, so /dispatch/rider/... is never read as a desk route.
  controllers: [RiderController, DeskController],
  providers: [DispatchService, DatabaseService],
})
export class DispatchModule {}
