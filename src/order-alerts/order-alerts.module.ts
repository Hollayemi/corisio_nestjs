import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { NotificationModule } from "../notification/notification.module.js";
import { OrderAlertsService } from "./order-alerts.service.js";

@Module({
  imports: [DatabaseModule, NotificationModule],
  providers: [OrderAlertsService],
  exports: [OrderAlertsService],
})
export class OrderAlertsModule {}
