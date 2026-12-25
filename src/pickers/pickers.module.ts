import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { OrderAlertsModule } from "../order-alerts/order-alerts.module.js";
import { PickersController } from "./pickers.controller.js";
import { PickersService } from "./pickers.service.js";

@Module({
  imports: [DatabaseModule, OrderAlertsModule],
  controllers: [PickersController],
  providers: [PickersService],
})
export class PickersModule {}
