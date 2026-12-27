import { Module } from "@nestjs/common";
import { MapsController } from "./maps.controller.js";
import { MapsService } from "./maps.service.js";
import { DatabaseService } from "../database/database.service.js";

@Module({
  controllers: [MapsController],
  providers: [MapsService, DatabaseService],
})
export class MapsModule {}
