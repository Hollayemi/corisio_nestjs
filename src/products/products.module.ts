import { Module } from "@nestjs/common";
import { ProductsService } from "./products.service.js";
import {
  
  PublicProductsController,
} from "./products.controller.js";
import { DatabaseService } from "../database/database.service.js";
import { CloudinaryService } from "../cloudinary/cloudinary.js";
import { PromotionFinderService } from "../promotions/promotion-finder.service.js";
import { AdminProductsController } from "./admin-products.controller.js";
import { OrderAlertsModule } from "../order-alerts/order-alerts.module.js";
import { ProductImportService } from "./import/product-import.service.js";
import { GlobalProductsController } from "./global-products.controller.js";

@Module({
  imports: [OrderAlertsModule],
  controllers: [PublicProductsController, AdminProductsController, GlobalProductsController],
  providers: [ProductsService, ProductImportService, DatabaseService, PromotionFinderService, CloudinaryService],
  exports: [ProductsService],
})
export class ProductsModule {}