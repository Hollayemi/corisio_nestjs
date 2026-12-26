import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { DocumentStorageService } from "./document-storage.service.js";
import { VerificationController } from "./verification.controller.js";
import { VerificationService } from "./verification.service.js";
import { OrderAlertsModule } from "../order-alerts/order-alerts.module.js";

/** Store identity verification (owner side). Platform review lives in super-admin. */
@Module({
  imports: [OrderAlertsModule, DatabaseModule],
  controllers: [VerificationController],
  providers: [VerificationService, DocumentStorageService],
  exports: [DocumentStorageService],
})
export class VerificationModule {}
