import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { DatabaseService } from "./database/database.service.js";

@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(private db: DatabaseService) {}

  @Get()
  async check() {
    try {
      await this.db.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException("Database unreachable");
    }
    return { message: "OK", data: { status: "ok" } };
  }
}
