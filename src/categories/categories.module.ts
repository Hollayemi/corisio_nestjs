import { Module } from "@nestjs/common";
import { CategoriesService } from "./categories.service.js";
import { PublicCategoriesController } from "./categories.controller.js";
import { DatabaseService } from "../database/database.service.js";

@Module({
  controllers: [PublicCategoriesController],
  providers: [CategoriesService, DatabaseService],
  exports: [CategoriesService],
})
export class CategoriesModule {}